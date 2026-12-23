import type { TenantId } from '../../../kernel/keyspace';
import type { UserService } from '../../user/services/user.service';
import { EMAIL_TEMPLATE } from '../constants/notification.constants';
import { NotificationTemplates } from '../services/notification-templates';

describe('NotificationTemplates', () => {
  const tenant = 'acme' as TenantId;
  const users = { findRecipient: jest.fn() };
  const templates = new NotificationTemplates(users as unknown as UserService);

  beforeEach(() => users.findRecipient.mockReset());

  it.each(Object.values(EMAIL_TEMPLATE))(
    'renders %s to the address read at send time, HTML-escaping the name',
    async (name) => {
      users.findRecipient.mockResolvedValue({
        name: '<img src=x onerror=alert(1)>&"\'',
        email: 'ada@example.com',
      });

      const email = await templates.email(name, tenant, 'user-1');

      expect(users.findRecipient).toHaveBeenCalledWith(tenant, 'user-1');
      expect(email?.to).toBe('ada@example.com');
      expect(email?.html).not.toContain('<img');
      expect(email?.html).toContain(
        '&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;',
      );
    },
  );

  it.each([
    ['deleted before the send', null],
    ['with no address', { name: 'Ada' }],
  ])('renders nothing for an account %s', async (_case, recipient) => {
    users.findRecipient.mockResolvedValue(recipient);
    await expect(
      templates.email(EMAIL_TEMPLATE.WELCOME, tenant, 'user-1'),
    ).resolves.toBeNull();
  });

  it('knows its own templates only', () => {
    expect(templates.has('welcome')).toBe(true);
    expect(templates.has('farewell')).toBe(false);
    expect(templates.has('toString')).toBe(false);
  });
});
