import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { httpError } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import type { AuthPayload } from "../../middleware/auth.js";
import { loginIdentifier } from "./auth.schemas.js";
import type { ChangePasswordInput, LoginInput, RegisterInput } from "./auth.schemas.js";

export interface UserDto {
  id: string;
  username: string | null;
  email: string;
  name: string;
  role: "admin" | "staff" | "viewer";
}

const JWT_SECRET = (() => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    console.error("FATAL: JWT_SECRET environment variable must be set and at least 32 characters long. Exiting.");
    process.exit(1);
  }
  return secret;
})();
const JWT_EXPIRES_IN = "8h";

function toUserDto(user: {
  id: string;
  username: string | null;
  email: string;
  name: string;
  role: string;
}): UserDto {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    name: user.name,
    role: user.role as UserDto["role"],
  };
}

function signToken(user: { id: string; email: string; role: UserDto["role"]; tokenVersion: number }): string {
  const payload: AuthPayload = { sub: user.id, email: user.email, role: user.role, tv: user.tokenVersion };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

export function findByIdentifier(identifier: string) {
  return prisma.user.findFirst({
    where: { OR: [{ username: identifier }, { email: identifier }] },
  });
}

export async function login(input: LoginInput): Promise<{ token: string; user: UserDto; roleId: string | null }> {
  const user = await findByIdentifier(loginIdentifier(input));

  if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) {
    throw httpError(401, "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
  }

  if (!user.active) {
    throw httpError(403, "บัญชีนี้ถูกปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ");
  }

  return { token: signToken(user), user: toUserDto(user), roleId: user.roleId };
}

/** Change one's own password. Ends every other session; the answer holds a token for this one. */
export async function changePassword(userId: string, input: ChangePasswordInput): Promise<{ token: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw httpError(404, "ไม่พบผู้ใช้");
  if (!(await bcrypt.compare(input.current_password, user.passwordHash))) {
    throw httpError(400, "รหัสผ่านปัจจุบันไม่ถูกต้อง");
  }
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await bcrypt.hash(input.new_password, 12), tokenVersion: { increment: 1 } },
  });
  return { token: signToken(updated) };
}

export async function register(
  input: RegisterInput
): Promise<{ user: UserDto }> {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw httpError(409, "อีเมลนี้ถูกใช้แล้ว");
  }

  if (input.username) {
    const usernameTaken = await prisma.user.findUnique({ where: { username: input.username } });
    if (usernameTaken) {
      throw httpError(409, "ชื่อผู้ใช้นี้ถูกใช้แล้ว");
    }
  }

  const passwordHash = await bcrypt.hash(input.password, 12);

  const user = await prisma.user.create({
    data: {
      username: input.username ?? null,
      email: input.email,
      passwordHash,
      name: input.name,
      role: input.role,
    },
  });

  return { user: toUserDto(user) };
}
