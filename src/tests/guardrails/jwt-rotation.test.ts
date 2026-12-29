import assert from "node:assert/strict";

process.env.APP_ENV = "test";
process.env.JWT_KEYS = JSON.stringify({
  "key-n": "test_secret_key_n_12345678901234567890",
  "key-n-plus-1": "test_secret_key_n1_9876543210987654321",
});
process.env.JWT_ACTIVE_KID = "key-n-plus-1";

const { revokeToken, signAccessToken, verifyAccessToken } = await import("../../auth.js");
const { redisClient } = await import("../../clients.js");

const basePayload = {
  sub: "00000000-0000-4000-8000-000000000001",
  email: "admin@p2027.local",
  country_code: "MZ",
  preferred_locale: "pt-MZ",
};

try {
  // 1. Token assinado com chave ativa (N+1) deve ser aceite
  const tokenN1 = signAccessToken(basePayload);
  const verifiedN1 = await verifyAccessToken(tokenN1);
  assert.ok(verifiedN1, "Token com chave N+1 deve ser válido");
  assert.equal(verifiedN1.sub, basePayload.sub);

  // 2. Token assinado com chave transitória (N) deve ser aceite
  const tokenN = signAccessToken(basePayload, { kid: "key-n" });
  const verifiedN = await verifyAccessToken(tokenN);
  assert.ok(verifiedN, "Token com chave transitória N deve ser válido");

  // 3. Token expirado deve ser rejeitado
  const expiredToken = signAccessToken(basePayload, { expiresIn: "-10s" });
  const verifiedExpired = await verifyAccessToken(expiredToken);
  assert.equal(verifiedExpired, null, "Token expirado deve ser rejeitado");

  // 4. Token revogado via Redis deve ser rejeitado
  const revokable = signAccessToken(basePayload, { expiresIn: "5m" });
  const wasRevoked = await revokeToken(revokable);
  assert.equal(wasRevoked, true, "revokeToken deve devolver true");
  const verifiedRevoked = await verifyAccessToken(revokable);
  assert.equal(verifiedRevoked, null, "Token revogado deve ser rejeitado");

  console.log("[test:jwt-rotation] OK — N+1, N transitório, expirado e revogado validados.");
} finally {
  if (redisClient.isOpen) {
    await redisClient.quit().catch(() => undefined);
  }
}
