import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../kernel/errors';
import type { TenantId } from '../../../kernel/keyspace';
import {
  GRAPH,
  type GraphNodeRef,
  type GraphPort,
} from '../../../infrastructure/graph/graph.port';
import type {
  ReadModelUser,
  UserReadModel,
} from '../../../foundation/user/interfaces/user-read-model.interface';
import {
  INVITED,
  MAX_INVITATION_HOPS,
  MAX_MEMBERS_PAGE,
  MEMBER_OF,
  TENANT_LABEL,
  USER_LABEL,
} from '../constants/membership-graph.constants';

/** A user's membership as carried by identity.user.created / identity.user.updated. */
export interface MembershipFacts {
  userId: string;
  /** User who invited this one, when somebody did. */
  invitedBy?: string;
}

export interface MembershipPage {
  limit?: number;
  offset?: number;
}

/**
 * Projection of tenant membership into the graph capability:
 *   (User)-[:MEMBER_OF]->(Tenant)   one per member
 *   (User)-[:INVITED]->(User)       inviter to invitee
 * Nodes carry ids only, no profile data. Every write is a MERGE, so a
 * replayed event changes nothing. A removed user loses MEMBER_OF but keeps
 * its node and INVITED edges, so chains through it stay intact. Removal is
 * terminal (a deleted user never comes back under its id), so an event that
 * arrives after it, such as a redelivered identity.user.updated, changes nothing.
 */
@Injectable()
export class MembershipGraphService implements UserReadModel {
  constructor(@Inject(GRAPH) private readonly graph: GraphPort) {}

  async isEnabled(): Promise<boolean> {
    return (await this.graph.health()).status !== 'disabled';
  }

  /**
   * False when the user was already removed; nothing is written then. One
   * change is one transaction: the check, the nodes and the edges commit
   * together, so a failure leaves no half-written membership and a removal
   * cannot land between the check and the writes.
   */
  recordMember(tenantId: TenantId, facts: MembershipFacts): Promise<boolean> {
    const user = userNode(facts.userId);
    const tenant = tenantNode(tenantId);
    const inviter =
      facts.invitedBy && facts.invitedBy !== facts.userId
        ? userNode(facts.invitedBy)
        : null;
    return this.graph.merge(tenantId, {
      unlessRemoved: user,
      nodes: [user, tenant, ...(inviter ? [inviter] : [])],
      edges: [
        { from: user, type: MEMBER_OF, to: tenant },
        ...(inviter ? [{ from: inviter, type: INVITED, to: user }] : []),
      ],
    });
  }

  /**
   * Leaves a tombstone even for a user never recorded, so an identity.user.created
   * that arrives after the identity.user.deleted cannot record a deleted member.
   */
  removeMember(tenantId: TenantId, userId: string): Promise<void> {
    return this.graph.removeNode(tenantId, userNode(userId), [MEMBER_OF]);
  }

  /**
   * Writes one user as the user store has them, for a rebuild. A deleted one
   * is removed first and only then linked to whoever invited them, so they are
   * no member for a moment even in an empty graph, and chains through them are
   * whole again.
   */
  async writeUser(
    tenantId: TenantId,
    { deleted, ...facts }: ReadModelUser,
  ): Promise<void> {
    if (!deleted) {
      await this.recordMember(tenantId, facts);
      return;
    }
    const { userId, invitedBy } = facts;
    await this.removeMember(tenantId, userId);
    if (!invitedBy || invitedBy === userId) return;
    const [user, inviter] = [userNode(userId), userNode(invitedBy)];
    await this.graph.merge(tenantId, {
      nodes: [inviter, user],
      edges: [{ from: inviter, type: INVITED, to: user }],
    });
  }

  /** Member user ids of the tenant, ordered by id. */
  async membersOf(
    tenantId: TenantId,
    page: MembershipPage = {},
  ): Promise<string[]> {
    return this.graph.neighbors(
      tenantId,
      tenantNode(tenantId),
      { type: MEMBER_OF, direction: 'in', label: USER_LABEL },
      boundedPage(page),
    );
  }

  /** Whom `userId` invited, removed users included, ordered by id. */
  async invitedBy(
    tenantId: TenantId,
    userId: string,
    page: MembershipPage = {},
  ): Promise<string[]> {
    return this.graph.neighbors(
      tenantId,
      userNode(userId),
      { type: INVITED, direction: 'out', label: USER_LABEL },
      boundedPage(page),
    );
  }

  /**
   * Who invited `userId`, then who invited them, up to `maxHops` steps;
   * nearest inviter first. Empty when the user has no recorded inviter.
   */
  async invitationChain(
    tenantId: TenantId,
    userId: string,
    maxHops = MAX_INVITATION_HOPS,
  ): Promise<string[]> {
    const hops = boundedInt(maxHops, 1, MAX_INVITATION_HOPS, 'maxHops');
    return this.graph.path(tenantId, userNode(userId), {
      type: INVITED,
      direction: 'in',
      maxHops: hops,
    });
  }
}

const userNode = (id: string): GraphNodeRef => ({ label: USER_LABEL, id });
const tenantNode = (id: TenantId): GraphNodeRef => ({
  label: TENANT_LABEL,
  id,
});

const boundedPage = ({ limit = 100, offset = 0 }: MembershipPage) => ({
  limit: boundedInt(limit, 1, MAX_MEMBERS_PAGE, 'limit'),
  offset: boundedInt(offset, 0, Number.MAX_SAFE_INTEGER, 'offset'),
});

function boundedInt(
  value: number,
  min: number,
  max: number,
  field: string,
): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw AppError.validation([
      { field, description: `must be an integer between ${min} and ${max}` },
    ]);
  }
  return value;
}
