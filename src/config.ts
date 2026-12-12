import "dotenv/config";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.PORT ?? 3000),
  get databaseUrl(): string {
    return required("DATABASE_URL");
  },
  get jwtSecret(): string {
    return required("JWT_SECRET");
  },
  cookieName: process.env.AUTH_COOKIE_NAME ?? "gorvara_session",
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS ?? 12),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? "8h",
  isProduction(): boolean {
    return process.env.NODE_ENV === "production";
  },
};
