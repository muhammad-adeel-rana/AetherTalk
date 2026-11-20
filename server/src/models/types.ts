export interface UserRow {
  id: string;
  phone: string;
  display_name: string;
  password_hash: string;
  public_key: unknown;
  created_at: Date;
}

export interface MessageRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  ciphertext: string | null;
  signature: string | null;
  client_ts: Date | null;
  server_ts: Date;
  delivered_at: Date | null;
  read_at: Date | null;
  sender_seen: number;
}
