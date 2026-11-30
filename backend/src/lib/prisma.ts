import { PrismaClient } from "@prisma/client";

// One client per process: PrismaClient keeps its own connection pool, so it is shared, not recreated per request.
export const prisma = new PrismaClient();
