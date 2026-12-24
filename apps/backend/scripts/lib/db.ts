/** The connection of the scripts that change what is stored (migrations, contract steps). */
import mongoose from 'mongoose';

export const MONGODB_URI =
  process.env.MONGODB_URI ??
  'mongodb://127.0.0.1:27018/tropis?replicaSet=rs0&directConnection=true';

export async function withDb<T>(fn: () => Promise<T>): Promise<T> {
  await mongoose.connect(MONGODB_URI);
  try {
    return await fn();
  } finally {
    await mongoose.disconnect();
  }
}
