// One shared Prisma client for the whole app (each `new PrismaClient()` opens its own connection pool).
const { PrismaClient } = require('@prisma/client');

module.exports = new PrismaClient();
