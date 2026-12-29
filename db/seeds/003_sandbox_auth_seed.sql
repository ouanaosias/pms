-- =============================================================================
-- Seed Determinístico (sandbox_lab) - password_hash (bcrypt) para users sandbox
-- Senha local de sandbox: changeme_sandbox_only
-- Hash bcrypt (cost 10) compatível com bcryptjs.compare
-- =============================================================================

UPDATE users
SET password_hash = '$2b$10$6aHAkGS.VceBbE/GpvWYJuJiMRXtmZnsgtkeYlDGFceDpUiiwnPXu'
WHERE email IN ('admin@p2027.local', 'manager@p2027.local', 'analyst@p2027.local')
  AND password_hash IS NULL;
