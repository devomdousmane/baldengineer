-- Deuxième adresse email facultative pour un client (ex. service comptabilité)
ALTER TABLE clients ADD COLUMN IF NOT EXISTS email_secondary text;
