import { createClient } from "npm:@supabase/supabase-js@2";
import {
  advanceMonotonicStatus,
  getProgressTarget,
  getSessionProgressTarget,
  isParticipantAComplete,
} from "./session-state.js";
import {
  createFilteredPhotoReceipt,
  filteredPhotoContract,
} from "./photo-processing-contract.js";

const bucket = "stillmate-photos";
const maxImageBytes = 8 * 1024 * 1024;
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const uploadLeaseMs = 2 * 60 * 1000;
const cleanupGraceMs = 24 * 60 * 60 * 1000;
const signedUrlLifetimeSeconds = 5 * 60;
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type Participant = "A" | "B";
type Filter = "natural" | "warm" | "faded" | "mono";

class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function response(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, ...extraHeaders, "Content-Type": "application/json" },
  });
}

function fail(message: string, status = 400): Response {
  return response({ error: message }, status);
}

function equalHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i += 1) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashClientIp(ip: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(serviceRoleKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function enforceSessionCreationLimit(request: Request): Promise<void> {
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip || ip.length > 64 || !/^[0-9a-fA-F:.]+$/.test(ip)) {
    throw new ApiError("Session creation is temporarily unavailable.", 503);
  }
  const { data, error } = await admin.rpc("consume_stillmate_session_creation_limit", {
    p_ip_hash: await hashClientIp(ip),
    p_now: new Date().toISOString(),
  });
  if (error || !Array.isArray(data) || !data[0]) {
    throw new ApiError("Session creation rate limiter is unavailable.", 503);
  }
  if (!data[0].allowed) {
    const retryAfterSeconds = Math.max(1, Number(data[0].retry_after_seconds) || 1);
    throw new ApiError(
      "Too many sessions created from this network. Please try again later.",
      429,
      retryAfterSeconds,
    );
  }
}

function decodeImage(encoded: string): Uint8Array {
  const normalized = encoded.replace(/\s/g, "");
  if (normalized.length > Math.ceil(maxImageBytes * 4 / 3) + 4) {
    throw new ApiError("Image must be less than 8 MB.", 413);
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new ApiError("Photograph data is not valid base64.", 400);
  }
  const binary = atob(normalized);
  if (binary.length < 4 || binary.length > maxImageBytes) {
    throw new ApiError("Image must be less than 8 MB.", 413);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new ApiError("Only JPEG photographs are accepted.", 400);
  }
  return bytes;
}

function isFilter(value: unknown): value is Filter {
  return value === "natural" || value === "warm" || value === "faded" || value === "mono";
}

function getProcessedPhotoPath(storagePath: string, filter: Filter): string {
  if (!/\.jpg$/i.test(storagePath)) {
    throw new Error("The stored photograph path is not a JPEG.");
  }
  return storagePath.replace(/\.jpg$/i, `.processed-${filter}.jpg`);
}

function getPhotoStoragePaths(storagePath: string): string[] {
  return [
    storagePath,
    ...(["natural", "warm", "faded", "mono"] as const)
      .map((filter) => getProcessedPhotoPath(storagePath, filter)),
  ];
}

async function verifyStoredPhoto(storagePath: string, expectedHash: string): Promise<string> {
  const { data, error } = await admin.storage.from(bucket).download(storagePath);
  if (error || !data) throw new Error("Could not verify the stored photograph.");
  const storedHash = await hashBytes(new Uint8Array(await data.arrayBuffer()));
  if (!equalHash(storedHash, expectedHash)) {
    throw new Error("The stored photograph did not match the uploaded image.");
  }
  return storedHash;
}

async function storeProcessedPhoto(
  storagePath: string,
  filter: Filter,
  bytes: Uint8Array,
): Promise<string> {
  const expectedHash = await hashBytes(bytes);
  const processedPath = getProcessedPhotoPath(storagePath, filter);
  const { error: uploadError } = await admin.storage
    .from(bucket)
    .upload(processedPath, bytes, {
      contentType: "image/jpeg",
      cacheControl: "3600",
      upsert: true,
    });
  if (uploadError) throw new Error("Could not save the processed photograph.");
  return verifyStoredPhoto(processedPath, expectedHash);
}

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const secretKeysValue = Deno.env.get("SUPABASE_SECRET_KEYS");
let secretKey: string | undefined;
if (secretKeysValue) {
  try {
    const secretKeys = JSON.parse(secretKeysValue);
    secretKey = secretKeys.default;
  } catch {
    throw new Error("SUPABASE_SECRET_KEYS must contain a valid key dictionary.");
  }
}
const serviceRoleKey = secretKey || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!supabaseUrl || !serviceRoleKey) {
  throw new Error("Supabase URL and an Edge Function secret/service-role key must be configured.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function authorize(sessionId: string, token: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new ApiError("Invalid session identifier.", 401);
  }
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new ApiError("Invalid participant token.", 401);

  const { data: session, error } = await admin
    .from("stillmate_sessions")
    .select("id, frame_count, status, created_at, expires_at, participant_a_token_hash, participant_b_token_hash")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error("Could not load the session.");
  if (!session) throw new ApiError("Session not found.", 401);

  const providedHash = await hashToken(token);
  let participant: Participant | null = null;
  if (equalHash(providedHash, session.participant_a_token_hash)) participant = "A";
  if (equalHash(providedHash, session.participant_b_token_hash)) participant = "B";
  if (!participant) throw new ApiError("Invalid session invitation token.", 401);
  rejectExpiredSession(session.expires_at);
  return { session, participant };
}

function rejectExpiredSession(expiresAt: string): void {
  if (Date.parse(expiresAt) <= Date.now()) {
    throw new ApiError("This session has expired.", 410);
  }
}

async function cleanupExpiredSessions() {
  const cutoff = new Date(Date.now() - cleanupGraceMs).toISOString();
  const { data: sessions, error: sessionsError } = await admin
    .from("stillmate_sessions")
    .select("id")
    .lt("expires_at", cutoff)
    .order("expires_at", { ascending: true })
    .limit(50);
  if (sessionsError) throw new Error("Could not find expired sessions for cleanup.");

  const sessionIds = (sessions || []).map((session) => session.id);
  const photosBySession = new Map<string, string[]>();
  if (sessionIds.length) {
    const { data: photos, error: photosError } = await admin
      .from("stillmate_photos")
      .select("session_id, storage_path")
      .in("session_id", sessionIds)
      .limit(600);
    if (photosError) throw new Error("Could not list expired session photographs.");
    for (const photo of photos || []) {
      const paths = photosBySession.get(photo.session_id) || [];
      paths.push(...getPhotoStoragePaths(photo.storage_path));
      photosBySession.set(photo.session_id, paths);
    }
  }

  let deletedSessions = 0;
  let failedSessions = 0;
  for (const sessionId of sessionIds) {
    const paths = photosBySession.get(sessionId) || [];
    let storageFailed = false;
    for (let index = 0; index < paths.length; index += 100) {
      const { error: removeError } = await admin.storage
        .from(bucket)
        .remove(paths.slice(index, index + 100));
      if (removeError) {
        storageFailed = true;
        break;
      }
    }
    if (storageFailed) {
      failedSessions += 1;
      continue;
    }

    const { data: deleted, error: deleteError } = await admin
      .from("stillmate_sessions")
      .delete()
      .eq("id", sessionId)
      .lt("expires_at", cutoff)
      .select("id")
      .maybeSingle();
    if (deleteError) {
      failedSessions += 1;
    } else if (deleted) {
      deletedSessions += 1;
    }
  }

  const oldRateLimitRows = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const { error: rateLimitCleanupError } = await admin
    .from("stillmate_session_creation_limits")
    .delete()
    .lt("daily_window_started_at", oldRateLimitRows);
  if (rateLimitCleanupError) throw new Error("Could not clean up expired rate-limit records.");

  return { deletedSessions, failedSessions };
}

async function listPhotos(
  sessionId: string,
  knownPhotoIds: Set<string>,
  refreshPhotoUrls: boolean,
) {
  let photos: Array<any> | null = null;
  let queryError: unknown = null;
  const latestQuery = await admin
    .from("stillmate_photos")
    .select("id, participant, frame_number, storage_path, filter, display_filter, source_is_unfiltered, mime_type, byte_size, submitted_at")
    .eq("session_id", sessionId)
    .eq("status", "submitted")
    .order("frame_number", { ascending: true });
  photos = latestQuery.data;
  queryError = latestQuery.error;

  if (queryError) {
    const legacyQuery = await admin
      .from("stillmate_photos")
      .select("id, participant, frame_number, storage_path, filter, mime_type, byte_size, submitted_at")
      .eq("session_id", sessionId)
      .eq("status", "submitted")
      .order("frame_number", { ascending: true });
    if (legacyQuery.error) throw new Error("Could not retrieve submitted photographs.");
    photos = (legacyQuery.data || []).map((photo) => ({
      ...photo,
      display_filter: null,
      source_is_unfiltered: false,
    }));
  }

  const directories = [...new Set((photos || []).map((photo) => photo.storage_path.slice(
    0,
    photo.storage_path.lastIndexOf("/"),
  )))];
  const listedFiles = await Promise.all(directories.map(async (directory) => {
    const { data, error: listError } = await admin.storage
      .from(bucket)
      .list(directory, { limit: 100 });
    if (listError) return [directory, new Set<string>()] as const;
    return [directory, new Set((data || []).map((file) => file.name))] as const;
  }));
  const filesByDirectory = new Map(listedFiles);

  const signedPhotos = await Promise.all((photos || []).map(async (photo) => {
    const displayFilter: Filter = isFilter(photo.display_filter)
      ? photo.display_filter
      : photo.filter;
    const processedPath = getProcessedPhotoPath(photo.storage_path, displayFilter);
    const directory = photo.storage_path.slice(0, photo.storage_path.lastIndexOf("/"));
    const processedExists = filesByDirectory.get(directory)?.has(
      processedPath.slice(processedPath.lastIndexOf("/") + 1),
    ) === true;
    const displayPath = processedExists ? processedPath : photo.storage_path;
    if (knownPhotoIds.has(photo.id) && !refreshPhotoUrls) {
      return {
        ...photo,
        filter: displayFilter,
        upload_filter: photo.filter,
        signed_url: null,
        processed_signed_url: null,
        source_signed_url: null,
        processed_image: processedExists,
      };
    }
    const { data, error: signedError } = await admin.storage
      .from(bucket)
      .createSignedUrl(displayPath, signedUrlLifetimeSeconds);
    if (signedError || !data?.signedUrl) {
      throw new Error("Could not authorize a stored photograph.");
    }
    let sourceSignedUrl: string | null = null;
    if (photo.source_is_unfiltered) {
      if (!processedExists) {
        sourceSignedUrl = data.signedUrl;
      } else {
        const { data: sourceData, error: sourceError } = await admin.storage
          .from(bucket)
          .createSignedUrl(photo.storage_path, signedUrlLifetimeSeconds);
        if (sourceError || !sourceData?.signedUrl) {
          throw new Error("Could not authorize the original photograph.");
        }
        sourceSignedUrl = sourceData.signedUrl;
      }
    }
    return {
      ...photo,
      filter: displayFilter,
      upload_filter: photo.filter,
      signed_url: data.signedUrl,
      processed_signed_url: data.signedUrl,
      source_signed_url: sourceSignedUrl,
      processed_image: processedExists,
    };
  }));
  return signedPhotos;
}

async function readSessionState(sessionId: string) {
  const { data: session, error } = await admin
    .from("stillmate_sessions")
    .select("status, expires_at")
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error("Could not load the current session status.");
  if (!session) throw new ApiError("Session not found.", 404);
  rejectExpiredSession(session.expires_at);
  return session;
}

async function advanceSessionStatus(sessionId: string, targetStatus: string): Promise<string> {
  return advanceMonotonicStatus(
    targetStatus,
    async () => (await readSessionState(sessionId)).status,
    async (currentStatus, nextStatus) => {
      const { data, error } = await admin.rpc("transition_stillmate_session", {
        p_session_id: sessionId,
        p_expected_status: currentStatus,
        p_target_status: nextStatus,
      });
      if (error) throw new Error("Could not advance session progress.");
      if (data === "expired") throw new ApiError("This session has expired.", 410);
      if (data === "invalid") throw new Error("The requested session transition is invalid.");
      return data === nextStatus;
    },
  );
}

async function updateSessionProgress(
  session: { id: string; frame_count: number },
  participant: Participant,
): Promise<string> {
  const { count, error: countError } = await admin
    .from("stillmate_photos")
    .select("id", { count: "exact", head: true })
    .eq("session_id", session.id)
    .eq("participant", participant)
    .eq("status", "submitted");
  if (countError) throw new Error("Photo saved, but session progress could not be updated.");

  const targetStatus = getProgressTarget(participant, count || 0, session.frame_count);
  await advanceSessionStatus(session.id, targetStatus);
  return (await readSessionState(session.id)).status;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return fail("Method not allowed.", 405);
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 12 * 1024 * 1024) return fail("Request is too large.", 413);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return fail("Request body must be valid JSON.");
  }

  try {
    const action = body.action;

    if (action === "create-session") {
      const frameCount = Number(body.frameCount);
      if (!Number.isInteger(frameCount) || frameCount < 2 || frameCount > 6) {
        throw new ApiError("Frame count must be between 2 and 6.", 400);
      }
      await enforceSessionCreationLimit(request);

      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      const participantAToken = randomToken();
      const participantBToken = randomToken();
      const { error } = await admin.from("stillmate_sessions").insert({
        id,
        frame_count: frameCount,
        status: "created",
        created_at: createdAt,
        participant_a_token_hash: await hashToken(participantAToken),
        participant_b_token_hash: await hashToken(participantBToken),
        expires_at: new Date(Date.now() + sessionLifetimeMs).toISOString(),
      });
      if (error) throw new Error("Could not create the session.");

      return response({
        sessionId: id,
        frameCount,
        createdAt,
        participant: "A",
        token: participantAToken,
        invitationToken: participantBToken,
      });
    }

    if (action === "cleanup-expired") {
      const expectedSecret = Deno.env.get("STILLMATE_CLEANUP_SECRET") || "";
      const providedSecret = request.headers.get("x-stillmate-cleanup-secret") || "";
      if (expectedSecret.length < 32) {
        throw new ApiError("Scheduled cleanup is not configured.", 503);
      }
      if (!equalHash(expectedSecret, providedSecret)) {
        throw new ApiError("Invalid cleanup authorization.", 401);
      }
      return response(await cleanupExpiredSessions());
    }

    const sessionId = String(body.sessionId || "");
    const token = String(body.token || "");
    const { session, participant } = await authorize(sessionId, token);

    if (action === "get-session") {
      const knownPhotoIds = new Set(
        (Array.isArray(body.knownPhotoIds) ? body.knownPhotoIds : [])
          .slice(0, 12)
          .filter((id): id is string =>
            typeof id === "string" &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
          ),
      );
      const photos = await listPhotos(session.id, knownPhotoIds, body.refreshPhotoUrls === true);
      const currentSession = await readSessionState(session.id);
      session.status = currentSession.status;
      session.expires_at = currentSession.expires_at;
      const participantACount = photos.filter((photo) => photo.participant === "A").length;
      const participantBCount = photos.filter((photo) => photo.participant === "B").length;
      await advanceSessionStatus(
        session.id,
        getSessionProgressTarget(participantACount, participantBCount, session.frame_count),
      );
      const latestSession = await readSessionState(session.id);
      session.status = latestSession.status;
      session.expires_at = latestSession.expires_at;
      return response({
        sessionId: session.id,
        frameCount: session.frame_count,
        createdAt: session.created_at,
        status: session.status,
        participant,
        photos,
      });
    }

    if (action === "update-photo-filter") {
      const frameNumber = Number(body.frameNumber);
      const filter = body.filter;
      if (!Number.isInteger(frameNumber) || frameNumber < 1 || frameNumber > session.frame_count) {
        throw new ApiError("Invalid frame number.", 400);
      }
      if (!isFilter(filter)) throw new ApiError("Invalid photograph filter.", 400);
      if (body.processingContract !== filteredPhotoContract) {
        throw new ApiError("The filtered-photo upload contract is unsupported. Reload Stillmate and retry.", 409);
      }
      if (typeof body.processedImageBase64 !== "string") {
        throw new ApiError("The processed photograph is required.", 400);
      }
      const processedBytes = decodeImage(body.processedImageBase64);
      const processedHash = await hashBytes(processedBytes);
      if (typeof body.processedImageSha256 !== "string" ||
          !equalHash(body.processedImageSha256, processedHash)) {
        throw new ApiError("The processed photograph hash did not match its image data.", 400);
      }

      const { data: existingPhoto, error: readError } = await admin
        .from("stillmate_photos")
        .select("id, storage_path, filter, content_hash, source_is_unfiltered")
        .eq("session_id", session.id)
        .eq("participant", participant)
        .eq("frame_number", frameNumber)
        .eq("status", "submitted")
        .maybeSingle();
      if (readError) throw new Error("Could not read the submitted photograph.");
      if (!existingPhoto) throw new ApiError("Your submitted photograph was not found.", 404);
      if (existingPhoto.source_is_unfiltered !== true) {
        throw new ApiError(
          "This photograph's original is unavailable, so its filter cannot be changed.",
          409,
        );
      }

      const sourceHash = await verifyStoredPhoto(
        existingPhoto.storage_path,
        existingPhoto.content_hash,
      );
      const storedProcessedHash = await storeProcessedPhoto(
        existingPhoto.storage_path,
        filter,
        processedBytes,
      );

      const { data: photo, error: updateError } = await admin
        .from("stillmate_photos")
        .update({ display_filter: filter })
        .eq("id", existingPhoto.id)
        .eq("source_is_unfiltered", true)
        .select("id, filter, display_filter, source_is_unfiltered")
        .maybeSingle();
      if (updateError) throw new Error("Could not save the photograph filter.");
      if (!photo) {
        throw new ApiError("This photograph's original is no longer available for editing.", 409);
      }
      await readSessionState(session.id);

      return response({
        updated: true,
        frameNumber,
        participant,
        filter: photo.display_filter || photo.filter,
        ...createFilteredPhotoReceipt(
          photo.display_filter || photo.filter,
          sourceHash,
          storedProcessedHash,
        ),
        upload_filter: photo.filter,
        source_is_unfiltered: photo.source_is_unfiltered,
      });
    }

    if (action === "submit-photo" || action === "submit-filtered-photo") {
      const frameNumber = Number(body.frameNumber);
      const operationId = String(body.operationId || "");
      const filter = body.filter;
      if (!Number.isInteger(frameNumber) || frameNumber < 1 || frameNumber > session.frame_count) {
        throw new ApiError("Invalid frame number.", 400);
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)) {
        throw new ApiError("Invalid upload operation identifier.", 400);
      }
      if (!isFilter(filter)) throw new ApiError("Invalid photograph filter.", 400);
      if (action === "submit-filtered-photo" && body.processingContract !== filteredPhotoContract) {
        throw new ApiError("The filtered-photo upload contract is unsupported. Reload Stillmate and retry.", 409);
      }
      if (typeof body.imageBase64 !== "string") throw new ApiError("Photograph data is required.", 400);
      const bytes = decodeImage(body.imageBase64);
      const contentHash = await hashBytes(bytes);
      if (action === "submit-filtered-photo" && typeof body.sourceImageSha256 !== "string") {
        throw new ApiError("The original photograph hash is required.", 400);
      }
      if (typeof body.sourceImageSha256 === "string" &&
          !equalHash(body.sourceImageSha256, contentHash)) {
        throw new ApiError("The original photograph hash did not match its image data.", 400);
      }

      let processedBytes: Uint8Array;
      if (typeof body.processedImageBase64 === "string") {
        processedBytes = decodeImage(body.processedImageBase64);
      } else if (filter === "natural") {
        processedBytes = bytes;
      } else {
        throw new ApiError("The processed photograph is required.", 400);
      }
      const processedHash = await hashBytes(processedBytes);
      if (action === "submit-filtered-photo" && typeof body.processedImageSha256 !== "string") {
        throw new ApiError("The processed photograph hash is required.", 400);
      }
      if (typeof body.processedImageSha256 === "string" &&
          !equalHash(body.processedImageSha256, processedHash)) {
        throw new ApiError("The processed photograph hash did not match its image data.", 400);
      }

      const { data: participantPhotos, error: listError } = await admin
        .from("stillmate_photos")
        .select("id, frame_number, operation_id, storage_path, content_hash, filter, status, upload_lease_until")
        .eq("session_id", session.id)
        .eq("participant", participant)
        .order("frame_number", { ascending: true });
      if (listError) throw new Error("Could not verify participant progress.");

      const submittedFrames = new Set(
        (participantPhotos || [])
          .filter((photo) => photo.status === "submitted")
          .map((photo) => photo.frame_number),
      );
      const expectedFrame = Array.from({ length: session.frame_count }, (_, index) => index + 1)
        .find((number) => !submittedFrames.has(number));

      if (participant === "B") {
        const { count, error: countError } = await admin
          .from("stillmate_photos")
          .select("id", { count: "exact", head: true })
          .eq("session_id", session.id)
          .eq("participant", "A")
          .eq("status", "submitted");
        if (countError) throw new Error("Could not verify Participant A's progress.");
        if (!isParticipantAComplete(count || 0, session.frame_count)) {
          throw new ApiError("Participant A must finish before Participant B can submit.", 409);
        }
      }

      if (expectedFrame !== frameNumber) {
        const existing = (participantPhotos || []).find((photo) => photo.frame_number === frameNumber);
        if (existing?.status === "submitted" &&
            existing.operation_id === operationId &&
            existing.content_hash === contentHash &&
            existing.filter === filter) {
          await verifyStoredPhoto(existing.storage_path, contentHash);
          const storedProcessedHash = await storeProcessedPhoto(
            existing.storage_path,
            filter,
            processedBytes,
          );
          const status = await updateSessionProgress(session, participant);
          return response({
            submitted: true,
            duplicate: true,
            ...createFilteredPhotoReceipt(filter, contentHash, storedProcessedHash),
            frameNumber,
            participant,
            status,
          });
        }
        throw new ApiError("Photographs must be submitted once and in frame order.", 409);
      }

      const existing = (participantPhotos || []).find((photo) => photo.frame_number === frameNumber);
      const storagePath = existing?.storage_path ||
        `${session.id}/${participant}/frame-${String(frameNumber).padStart(2, "0")}.jpg`;
      let photoId: string;

      if (existing) {
        if (existing.operation_id !== operationId) {
          throw new ApiError("An upload for this frame is already in progress. Retry the original confirmation.", 409);
        }
        if (existing.content_hash !== contentHash || existing.filter !== filter) {
          throw new ApiError("This upload operation was already used for different photograph data.", 409);
        }
        if (existing.status === "submitted") {
          await verifyStoredPhoto(existing.storage_path, contentHash);
          const storedProcessedHash = await storeProcessedPhoto(
            existing.storage_path,
            filter,
            processedBytes,
          );
          const status = await updateSessionProgress(session, participant);
          return response({
            submitted: true,
            duplicate: true,
            ...createFilteredPhotoReceipt(filter, contentHash, storedProcessedHash),
            frameNumber,
            participant,
            status,
          });
        }
        photoId = existing.id;
        const leaseUntil = new Date(Date.now() + uploadLeaseMs).toISOString();
        const { data: claimed, error: pendingUpdateError } = await admin.from("stillmate_photos")
          .update({ upload_lease_until: leaseUntil, byte_size: bytes.byteLength })
          .eq("id", photoId)
          .eq("operation_id", operationId)
          .eq("status", "uploading")
          .lte("upload_lease_until", new Date().toISOString())
          .select("id")
          .maybeSingle();
        if (pendingUpdateError) throw new Error("Could not resume the pending photograph upload.");
        if (!claimed) {
          const retryAfter = Math.max(
            1,
            Math.ceil((Date.parse(existing.upload_lease_until) - Date.now()) / 1000),
          );
          throw new ApiError(
            "This upload is already in progress. Retry the same confirmation after the current upload finishes.",
            409,
            retryAfter,
          );
        }
      } else {
        const leaseUntil = new Date(Date.now() + uploadLeaseMs).toISOString();
        const { data: photo, error: insertError } = await admin
          .from("stillmate_photos")
          .insert({
            session_id: session.id,
            participant,
            frame_number: frameNumber,
            storage_path: storagePath,
            operation_id: operationId,
            content_hash: contentHash,
            filter,
            source_is_unfiltered: true,
            mime_type: "image/jpeg",
            byte_size: bytes.byteLength,
            status: "uploading",
            upload_lease_until: leaseUntil,
          })
          .select("id")
          .single();
        if (insertError || !photo) {
          if (insertError?.code === "23505") {
            throw new ApiError(
              "Another upload already reserved this frame. Retry only the original confirmation.",
              409,
            );
          }
          throw new Error("Could not reserve the photograph record.");
        }
        photoId = photo.id;
      }

      await readSessionState(session.id);
      let storedProcessedHash: string;
      try {
        storedProcessedHash = await storeProcessedPhoto(storagePath, filter, processedBytes);
      } catch (error) {
        const { error: releaseError } = await admin.from("stillmate_photos")
          .update({ upload_lease_until: new Date().toISOString() })
          .eq("id", photoId)
          .eq("operation_id", operationId)
          .eq("status", "uploading");
        if (releaseError) {
          throw new Error("Processed photo verification failed; retry will be available after the current upload lease expires.");
        }
        const detail = error instanceof Error ? ` ${error.message}` : "";
        throw new Error(`Processed photo verification failed.${detail} Retry confirmation to resume.`);
      }

      const { error: sourceUploadError } = await admin.storage
        .from(bucket)
        .upload(storagePath, bytes, {
          contentType: "image/jpeg",
          cacheControl: "3600",
          upsert: true,
        });
      if (sourceUploadError) {
        const { error: releaseError } = await admin.from("stillmate_photos")
          .update({ upload_lease_until: new Date().toISOString() })
          .eq("id", photoId)
          .eq("operation_id", operationId)
          .eq("status", "uploading");
        if (releaseError) throw new Error("Photo upload failed; retry will be available after the current upload lease expires.");
        throw new Error("Photo upload failed. Retry confirmation to resume.");
      }
      try {
        await verifyStoredPhoto(storagePath, contentHash);
      } catch (error) {
        const { error: releaseError } = await admin.from("stillmate_photos")
          .update({ upload_lease_until: new Date().toISOString() })
          .eq("id", photoId)
          .eq("operation_id", operationId)
          .eq("status", "uploading");
        if (releaseError) {
          throw new Error("Original photo verification failed; retry will be available after the current upload lease expires.");
        }
        const detail = error instanceof Error ? ` ${error.message}` : "";
        throw new Error(`Original photo verification failed.${detail} Retry confirmation to resume.`);
      }

      const { data: finalization, error: finalizationError } = await admin.rpc(
        "finalize_stillmate_photo",
        {
          p_session_id: session.id,
          p_photo_id: photoId,
          p_operation_id: operationId,
          p_participant: participant,
          p_filter: filter,
          p_content_hash: contentHash,
        },
      );
      if (finalizationError) {
        throw new Error("The photo uploaded but could not be finalized. Retry the original confirmation.");
      }
      if (finalization === "expired") {
        const { error: removeError } = await admin.storage
          .from(bucket)
          .remove(getPhotoStoragePaths(storagePath));
        if (removeError) {
          throw new Error("The session expired during upload and its unsubmitted image could not be removed; scheduled cleanup will retry.");
        }
        throw new ApiError("This session expired during upload; the photograph was not submitted.", 410);
      }
      if (finalization !== "finalized" && finalization !== "already_submitted") {
        throw new ApiError("This upload reservation is no longer active. Retry the original confirmation.", 409);
      }

      const nextStatus = await updateSessionProgress(session, participant);

      return response({
        submitted: true,
        ...createFilteredPhotoReceipt(filter, contentHash, storedProcessedHash),
        frameNumber,
        participant,
        status: nextStatus,
      });
    }

    return fail("Unsupported action.", 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed.";
    const status = error instanceof ApiError ? error.status : 500;
    const extraHeaders = error instanceof ApiError && error.retryAfterSeconds
      ? { "Retry-After": String(error.retryAfterSeconds) }
      : {};
    return response({ error: message }, status, extraHeaders);
  }
});
