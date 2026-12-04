/**
 * Artifact versioning through /api/conversations.
 *
 * The handler used to compute `version = max + 1`, clear `is_current` and insert
 * in three separate REST calls, so two concurrent saves could create the same
 * version and leave two current rows. It now calls the atomic RPCs from
 * migration 0017; these tests pin that contract (and that the client can no
 * longer steer the version).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleConversations } from "../functions/api/_lib/conversationsHandler";

const ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};
const CONVERSATION = "11111111-1111-4111-8111-111111111111";
const ARTIFACT = "22222222-2222-4222-8222-222222222222";

interface Call {
  path: string;
  method: string;
  body: unknown;
}

function installFetchMock(options: { appendError?: string; activateError?: string } = {}) {
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (url.endsWith("/auth/v1/user")) return json({ id: "user-1", email: "user@example.com" });
      if (!url.includes("/rest/v1/")) return json([], 404);
      const path = url.split("/rest/v1/")[1]!;
      calls.push({ path, method, body });

      if (path.startsWith("profiles?")) {
        return json([
          {
            id: "user-1",
            email: "user@example.com",
            display_name: "Alice",
            role: "user",
            status: "active",
            credits: 5,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: "2026-01-01T00:00:00.000Z",
            last_seen_at: new Date().toISOString(),
          },
        ]);
      }
      if (path.startsWith("app_settings")) return json([{ id: true, signup_open: true }]);
      if (path.startsWith("rpc/ensure_user_credits")) return json([{ balance: 5, granted: false }]);
      if (path.startsWith("conversations?")) {
        return json([{ id: CONVERSATION, user_id: "user-1", title: "Project", archived: false }]);
      }
      if (path.startsWith("rpc/append_project_artifact")) {
        if (options.appendError) return json({ message: options.appendError }, 400);
        return json([{ id: ARTIFACT, conversation_id: CONVERSATION, version: 7, is_current: true }]);
      }
      if (path.startsWith("rpc/activate_project_artifact")) {
        if (options.activateError) return json({ message: options.activateError }, 400);
        return json([{ id: ARTIFACT, conversation_id: CONVERSATION, version: 2, is_current: true }]);
      }
      return json([]);
    }),
  );
  return calls;
}

function request(path: string, method: string, body?: unknown): Request {
  return new Request(`https://app.example.com/api/conversations/${CONVERSATION}${path}`, {
    method,
    headers: {
      Authorization: "Bearer jwt",
      "Content-Type": "application/json",
      "cf-connecting-ip": "203.0.113.9",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("artifact append", () => {
  it("appends through the atomic RPC and never writes project_artifacts directly", async () => {
    const calls = installFetchMock();
    const res = await handleConversations(
      request("/artifacts", "POST", {
        codeContent: "export default function App() { return null }",
        filePath: "App.tsx",
        previewType: "react",
        files: [{ path: "App.tsx" }],
        // A client-supplied version must be ignored.
        version: 99,
        is_current: false,
      }),
      ENV,
    );

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toMatchObject({ data: { artifact: { id: ARTIFACT, version: 7, is_current: true } } });
    const appends = calls.filter((c) => c.path.startsWith("rpc/append_project_artifact"));
    expect(appends).toHaveLength(1);
    expect(appends[0]!.body).toEqual({
      p_conversation_id: CONVERSATION,
      p_message_id: null,
      p_file_path: "App.tsx",
      p_code_content: "export default function App() { return null }",
      p_files: [{ path: "App.tsx" }],
      p_preview_type: "react",
    });
    expect(calls.some((c) => c.path.startsWith("project_artifacts") && c.method !== "GET")).toBe(false);
  });

  it("answers 404 when the conversation no longer exists", async () => {
    installFetchMock({ appendError: "append_project_artifact: conversation 1111 not found" });
    const res = await handleConversations(request("/artifacts", "POST", { codeContent: "x" }), ENV);
    expect(res.status).toBe(404);
  });

  it("still rejects empty code", async () => {
    installFetchMock();
    const res = await handleConversations(request("/artifacts", "POST", { codeContent: "   " }), ENV);
    expect(res.status).toBe(400);
  });
});

describe("artifact activation", () => {
  it("activates through the atomic RPC", async () => {
    const calls = installFetchMock();
    const res = await handleConversations(request(`/artifacts/${ARTIFACT}/activate`, "POST"), ENV);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ data: { artifact: { version: 2, is_current: true } } });
    const activations = calls.filter((c) => c.path.startsWith("rpc/activate_project_artifact"));
    expect(activations).toHaveLength(1);
    expect(activations[0]!.body).toEqual({ p_conversation_id: CONVERSATION, p_artifact_id: ARTIFACT });
    expect(calls.some((c) => c.path.startsWith("project_artifacts") && c.method !== "GET")).toBe(false);
  });

  it("answers 404 for an artifact from another conversation", async () => {
    installFetchMock({ activateError: "activate_project_artifact: artifact 2222 does not belong to conversation 1111" });
    const res = await handleConversations(request(`/artifacts/${ARTIFACT}/activate`, "POST"), ENV);
    expect(res.status).toBe(404);
  });

  it("rejects a non-uuid artifact id before touching the database", async () => {
    const calls = installFetchMock();
    const res = await handleConversations(request("/artifacts/not-a-uuid/activate", "POST"), ENV);
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.path.startsWith("rpc/activate_project_artifact"))).toBe(false);
  });
});
