/**
 * Gate for gRPC server reflection (grpc.reflection.v1 / v1alpha), which lets
 * grpcurl, grpcui and Postman discover the full service schema without proto
 * files.
 *
 * Reflection reveals the complete API surface, so it is ON for any
 * non-production NODE_ENV and OFF in production unless explicitly opted in
 * with GRPC_REFLECTION=true. The same gate applies to all three listeners
 * (public, admin and internal): the network already keeps outsiders from the
 * internal one in production (ClusterIP + NetworkPolicy), but nothing inside
 * should learn the API for free either. GRPC_REFLECTION=true opens all three
 * when debugging inside the cluster. Each listener only reflects the services it
 * serves (transport/rpc/reflection.ts).
 */
export function grpcReflectionEnabled(
  nodeEnv: string,
  reflectionFlag: boolean,
): boolean {
  return nodeEnv !== 'production' || reflectionFlag;
}
