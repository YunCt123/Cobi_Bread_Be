import { Injectable, Logger } from '@nestjs/common';

export type GeminiFailureReason =
  | 'missing_api_key'
  | 'quota_exceeded'
  | 'timeout'
  | 'upstream_error'
  | 'empty_response';

export interface GeminiGenerateInput {
  systemInstruction: string;
  userPrompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxOutputTokens?: number;
  temperature?: number;
  responseMimeType?: 'application/json' | 'text/plain';
  timeoutMs?: number;
}

export interface GeminiGenerateResult {
  ok: boolean;
  text: string | null;
  model: string;
  reason?: GeminiFailureReason;
  statusCode?: number;
  usage?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export const DEFAULT_GEMINI_FREE_MODEL = 'gemini-2.5-flash';
const DEFAULT_GEMINI_TIMEOUT_MS = 8000;

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);

  getModelName(): string {
    const configured = process.env.GEMINI_MODEL?.trim();
    return configured && configured.length > 0
      ? configured
      : DEFAULT_GEMINI_FREE_MODEL;
  }

  isConfigured(): boolean {
    const key = process.env.GEMINI_API_KEY?.trim();
    return Boolean(key && key.length > 0);
  }

  async generate(input: GeminiGenerateInput): Promise<GeminiGenerateResult> {
    const model = this.getModelName();
    const apiKey = process.env.GEMINI_API_KEY?.trim();

    if (!apiKey) {
      return {
        ok: false,
        text: null,
        model,
        reason: 'missing_api_key',
      };
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const contents: Array<{
      role: 'user' | 'model';
      parts: Array<{ text: string }>;
    }> = [];

    if (Array.isArray(input.history)) {
      for (const turn of input.history.slice(-6)) {
        const trimmed = turn.content.trim().slice(0, 300);
        if (!trimmed) continue;
        contents.push({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: trimmed }],
        });
      }
    }

    contents.push({
      role: 'user',
      parts: [{ text: input.userPrompt }],
    });

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: input.systemInstruction }],
          },
          contents,
          generationConfig: {
            temperature: input.temperature ?? 0.25,
            maxOutputTokens: input.maxOutputTokens ?? 450,
            ...(input.responseMimeType
              ? { responseMimeType: input.responseMimeType }
              : {}),
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const reason: GeminiFailureReason =
          response.status === 429 ? 'quota_exceeded' : 'upstream_error';
        this.logger.warn(
          `Gemini call failed (model=${model}, status=${response.status}, reason=${reason})`,
        );
        return {
          ok: false,
          text: null,
          model,
          reason,
          statusCode: response.status,
        };
      }

      const payload = (await response.json()) as GeminiApiResponse;
      const text =
        payload.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? '')
          .join('')
          .trim() ?? '';

      if (!text) {
        this.logger.warn(`Gemini returned empty candidate (model=${model})`);
        return {
          ok: false,
          text: null,
          model,
          reason: 'empty_response',
          statusCode: response.status,
        };
      }

      const promptTokens = payload.usageMetadata?.promptTokenCount ?? 0;
      const candidateTokens = payload.usageMetadata?.candidatesTokenCount ?? 0;
      const totalTokens =
        payload.usageMetadata?.totalTokenCount ??
        promptTokens + candidateTokens;

      return {
        ok: true,
        text,
        model,
        statusCode: response.status,
        usage: {
          promptTokenCount: promptTokens,
          candidatesTokenCount: candidateTokens,
          totalTokenCount: totalTokens,
        },
      };
    } catch (error: unknown) {
      const isAbort =
        error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError');
      const reason: GeminiFailureReason = isAbort
        ? 'timeout'
        : 'upstream_error';
      this.logger.warn(
        `Gemini request exception (model=${model}, reason=${reason})`,
      );
      return {
        ok: false,
        text: null,
        model,
        reason,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
