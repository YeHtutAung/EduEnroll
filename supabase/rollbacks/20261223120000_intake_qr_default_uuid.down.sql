-- Rollback of 20261223120000_intake_qr_default_uuid.sql: new events default to
-- the signed 'jwt' QR again. Events created meanwhile keep whatever they have.

ALTER TABLE public.intakes
  ALTER COLUMN ticket_qr_format SET DEFAULT 'jwt';

COMMENT ON COLUMN public.intakes.ticket_qr_format IS
  'What the e-ticket QR encodes: jwt (signed token, kuunyi-scanner) or uuid (bare tickets.id, third-party scanner).';
