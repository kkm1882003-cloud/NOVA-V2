/**
 * geminiService.ts
 *
 * Handles all Gemini API interactions and secure API key management via Tauri.
 * - API key is stored in OS native keychain (Windows Credential Manager, etc.)
 * - Supports streaming responses via generateContentStream
 * - Uses the modern @google/genai SDK (the old @google/generative-ai SDK is
 *   deprecated/end-of-life and must not be reintroduced).
 */

import { GoogleGenAI } from '@google/genai';
import { logger } from '$lib/utils/logger';

// Gemini REST API version used for the raw fetch calls below (key validation, model listing).
// The SDK itself picks its own API version internally; this constant only applies to the
// two places in this file that call `fetch` directly.
const GEMINI_API_VERSION = 'v1beta';

// Detect if we're running inside a Tauri app
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

// ─── API Key Management ────────────────────────────────────────────────────

/**
 * Retrieve API key from OS keychain (Tauri) or localStorage (browser fallback).
 */
export async function getApiKey(): Promise<string> {
  if (isTauri) {
    try {
      const key = await tauriInvoke<string | null>('get_api_key');
      return key ?? '';
    } catch (err) {
      logger.error('Failed to get API key from keychain', err);
      return '';
    }
  }
  return localStorage.getItem('nova-gemini-api-key') ?? '';
}

/**
 * Save API key to OS keychain (Tauri) or localStorage (browser fallback).
 */
export async function saveApiKey(key: string): Promise<void> {
  if (isTauri) {
    try {
      await tauriInvoke<void>('save_api_key', { key });
    } catch (err) {
      logger.error('Failed to save API key to keychain', err);
      throw err;
    }
  } else {
    localStorage.setItem('nova-gemini-api-key', key);
  }
}

/**
 * Delete API key from OS keychain (Tauri) or localStorage (browser fallback).
 */
export async function deleteApiKey(): Promise<void> {
  if (isTauri) {
    try {
      await tauriInvoke<void>('delete_api_key');
    } catch (err) {
      logger.error('Failed to delete API key from keychain', err);
    }
  } else {
    localStorage.removeItem('nova-gemini-api-key');
  }
}

// ─── Gemini API ────────────────────────────────────────────────────────────

/**
 * The default model to use.
 * Gemini 2.5 family is scheduled to shut down October 2026 — migrate to Gemini 3.x
 * (e.g. gemini-3-flash) before then.
 */
export const GEMINI_MODEL = 'gemini-2.5-flash';

function getGenAI(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}

// Minimal shape of the REST /models list response — only what we actually read.
interface GeminiModelListItem {
  name: string;
  supportedGenerationMethods?: string[];
}
interface GeminiModelListResponse {
  models?: GeminiModelListItem[];
}

/**
 * Validate an API key by calling the Gemini REST models endpoint.
 * Uses a direct fetch instead of the SDK to avoid any SDK-level issues.
 * Returns { valid: boolean, error?: string } so callers can show the real error.
 */
export async function testApiKey(apiKey: string): Promise<{ valid: boolean; error?: string }> {
  if (!apiKey || !apiKey.trim()) return { valid: false, error: 'API key is empty.' };

  try {
    // Hit the models list endpoint — cheap, requires a valid key, no quota consumed
    const res = await fetch(
      `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models?key=${encodeURIComponent(apiKey.trim())}`,
      { method: 'GET' },
    );

    if (res.ok) {
      return { valid: true };
    }

    // Parse error body for a helpful message
    let errMsg = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      errMsg = body?.error?.message ?? errMsg;
    } catch {
      // ignore parse errors
    }
    logger.error('Gemini key validation failed:', errMsg);
    return { valid: false, error: errMsg };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    logger.error('Gemini key validation network error:', msg);
    return { valid: false, error: msg };
  }
}

/**
 * Lists available models for the given API key. For debugging purposes only
 * (used when a `model not found` error is caught, to log what IS available).
 * Uses a raw REST call rather than the SDK, since it only needs to run in an
 * error path and a plain fetch keeps this decoupled from SDK version changes.
 */
async function listModels(apiKey: string): Promise<void> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models?key=${encodeURIComponent(apiKey)}`,
      { method: 'GET' },
    );
    const body: GeminiModelListResponse = await res.json();
    const modelIds = (body.models ?? []).map((m: GeminiModelListItem) => m.name).join(', ');
    logger.info('Available models:', modelIds);
  } catch (err) {
    logger.error('Failed to list models:', err);
  }
}

/**
 * Send a message and receive a full (non-streaming) response.
 */
export async function generateContent(userMessage: string, systemPrompt?: string): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error('API Key is missing. Please set your Gemini API Key in Settings.');
  }

  const ai = getGenAI(apiKey);

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: userMessage,
      config: systemPrompt ? { systemInstruction: systemPrompt } : undefined,
    });
    return response.text ?? '';
  } catch (err) {
    logger.error('Gemini API error:', err);
    if (err instanceof Error && err.message.includes('404')) {
      await listModels(apiKey);
      throw new Error(
        'This AI model is no longer available. Please update the application or change the model in the settings.',
      );
    }
    throw err;
  }
}

/**
 * Send a message and receive a streaming response.
 * Calls `onChunk` for each text chunk as it arrives.
 * Returns the complete final text.
 */
export async function generateContentStream(
  userMessage: string,
  onChunk: (chunk: string) => void,
  systemPrompt?: string,
): Promise<string> {
  const apiKey = await getApiKey();
  if (!apiKey) {
    throw new Error('API Key is missing. Please set your Gemini API Key in Settings.');
  }

  const ai = getGenAI(apiKey);

  let fullText = '';
  try {
    const stream = await ai.models.generateContentStream({
      model: GEMINI_MODEL,
      contents: userMessage,
      config: systemPrompt ? { systemInstruction: systemPrompt } : undefined,
    });

    for await (const chunk of stream) {
      const chunkText = chunk.text;
      if (chunkText) {
        fullText += chunkText;
        onChunk(chunkText);
      }
    }
  } catch (err) {
    logger.error('Gemini API streaming error:', err);
    if (err instanceof Error && err.message.toLowerCase().includes('not found')) {
      logger.info('Model not found, attempting to list available models for debugging.');
      await listModels(apiKey);
      throw new Error(
        'This AI model is no longer available. Please update the application or change the model in the settings.',
      );
    }
    throw err;
  }

  return fullText;
}
