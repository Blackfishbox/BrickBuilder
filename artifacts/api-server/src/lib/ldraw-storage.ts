import { Storage } from "@google-cloud/storage";
import { ExternalAccountClient } from "google-auth-library";

// Replit-managed credentials: no application key or user-upload endpoint.
const authClient = ExternalAccountClient.fromJSON({
  audience: "replit",
  subject_token_type: "access_token",
  token_url: "http://127.0.0.1:1106/token",
  type: "external_account",
  credential_source: {
    url: "http://127.0.0.1:1106/credential",
    format: { type: "json", subject_token_field_name: "access_token" },
  },
  universe_domain: "googleapis.com",
});

if (!authClient) {
  throw new Error("Unable to initialize Replit-managed LDraw credentials.");
}

authClient.scopes = ["https://www.googleapis.com/auth/cloud-platform"];

export const ldrawStorage = new Storage({ projectId: "", authClient });
