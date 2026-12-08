export interface Env {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CURIO_APP_URL?: string;
  AI?: {
    run(model: string, input: { text: string[] }): Promise<{ data?: number[][] }>;
  };
}
