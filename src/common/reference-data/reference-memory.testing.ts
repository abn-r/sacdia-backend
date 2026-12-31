import type { PrismaService } from '../../prisma/prisma.service';
import { enableReferenceMemory } from './reference-memory';

/** Stub that remembers reference data like the application client does. */
export function applicationClientStub(delegates: object = {}): PrismaService {
  const client = { ...delegates };
  enableReferenceMemory(client);
  return client as unknown as PrismaService;
}
