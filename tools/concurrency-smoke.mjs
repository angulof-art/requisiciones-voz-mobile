import assert from "node:assert/strict";
import { setSupabaseSessionContext, syncRequisitionToSupabase } from "../src/supabase.js";

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  if (options.method === "PATCH") {
    assert.ok(String(url).includes("revision_number=eq.2"));
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
};

setSupabaseSessionContext(
  { access_token: "qa-token" },
  { userId: "user-a", organizationId: "org-a", locationId: "loc-a", departmentId: "dept-a", permissions: [] }
);

const requisition = {
  id: "req-conflict",
  requisitionNumber: "REQ-20260823-0001",
  requestedBy: "QA",
  requestedByUserId: "user-a",
  organizationId: "org-a",
  locationId: "loc-a",
  departmentId: "dept-a",
  revisionNumber: 3,
  lastSyncedRevision: 2,
  status: "draft",
  items: [],
  changes: [],
  createdAt: "2026-08-23T12:00:00Z",
  updatedAt: "2026-08-23T13:00:00Z"
};

const settings = { enabled: true, url: "https://example.supabase.co", publishableKey: "sb_publishable_qa", workspaceId: "main" };
await assert.rejects(() => syncRequisitionToSupabase(settings, requisition, []),
  (error) => error.code === "sync_conflict" && error.requisitionId === requisition.id
);

requisition.items = [{ id: "item-keep", productName: "Banano", quantity: 2, unit: "und" }];
const itemRequests = [];
let failItemWrite = true;
globalThis.fetch = async (url, options = {}) => {
  if (options.method === "PATCH") {
    return new Response('[{"revision_number":4,"updated_at":"2026-08-23T13:01:00Z"}]', {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }
  if (String(url).includes("/requisition_items?")) {
    itemRequests.push(options.method);
    if (options.method === "GET") return Response.json([{ id: "item-keep" }, { id: "item-old" }]);
    if (options.method === "POST" && failItemWrite) return Response.json({ message: "temporary item failure" }, { status: 500 });
    if (options.method === "DELETE") {
      assert.equal(new URL(url).searchParams.get("id"), 'in.("item-old")');
    }
    return new Response(null, { status: 204 });
  }
  return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
};

await assert.rejects(
  () => syncRequisitionToSupabase(settings, requisition, []),
  (error) => error.status === 500 && error.technical.includes("temporary item failure")
);
assert.equal(requisition.lastSyncedRevision, 4);
assert.equal(requisition.syncStatus, "pending");
assert.deepEqual(itemRequests, ["GET", "POST"]);
failItemWrite = false;
itemRequests.length = 0;
await syncRequisitionToSupabase(settings, requisition, []);
assert.deepEqual(itemRequests, ["GET", "POST", "DELETE"]);
assert.equal(requisition.syncStatus, "synced");

globalThis.fetch = originalFetch;
console.log("Concurrency smoke OK");
