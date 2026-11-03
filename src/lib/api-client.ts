import fs from "node:fs";
import path from "node:path";

export interface ApiClientOptions {
  serverUrl: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly errorKey?: string,
    public readonly errorCode?: string,
    public readonly taskId?: string,
    public readonly sessionId?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class PaApiClient {
  private readonly serverUrl: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof globalThis.fetch;

  constructor(options: ApiClientOptions) {
    this.serverUrl = options.serverUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetch ?? globalThis.fetch;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
    };
  }

  private buildUrl(apiPath: string): string {
    return `${this.serverUrl}${apiPath}`;
  }

  private async handleResponse(response: Response): Promise<void> {
    if (response.ok) return;

    let body: string;
    try {
      body = await response.text();
    } catch {
      body = "";
    }

    const errorKey = extractErrorKey(body);
    const errorCode = extractField(body, "errorCode");
    const taskId = extractField(body, "taskId");
    const sessionId = extractField(body, "sessionId");
    let details: Record<string, unknown> | undefined;
    try { details = JSON.parse(body); } catch { /* Non-JSON responses have no details. */ }

    switch (response.status) {
      case 401:
        throw new ApiError(
          'Authentication failed. Run "pa config set apiKey <key>" to configure.',
          401,
          errorKey, errorCode, taskId, sessionId, details,
        );
      case 403:
        throw new ApiError("Permission denied.", 403, errorKey, errorCode, taskId, sessionId, details);
      case 404:
        throw new ApiError(
          `Resource not found. ${extractErrorMessage(body)}`,
          404,
          errorKey, errorCode, taskId, sessionId, details,
        );
      case 409:
        throw new ApiError(
          `Conflict. ${extractErrorMessage(body)}`,
          409,
          errorKey, errorCode, taskId, sessionId, details,
        );
      case 410:
        if (errorKey === "insightsJobResultExpired") {
          throw new ApiError("Insight job result has expired.", 410, errorKey, errorCode, taskId, sessionId, details);
        }
        throw new ApiError(
          `Resource expired. ${extractErrorMessage(body)}`,
          410,
          errorKey, errorCode, taskId, sessionId, details,
        );
      default:
        throw new ApiError(
          `Server error (${response.status}). ${extractErrorMessage(body)}`,
          response.status,
          errorKey, errorCode, taskId, sessionId, details,
        );
    }
  }

  async getJson<T = unknown>(apiPath: string, signal?: AbortSignal): Promise<T> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        ...(signal ? { signal, redirect: "error" as const } : {}),
        method: "GET",
        headers: this.headers(),
      });
      await this.handleResponse(response);
      return (await response.json()) as T;
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async delete(apiPath: string): Promise<void> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        method: "DELETE",
        headers: this.headers(),
      });
      await this.handleResponse(response);
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async deleteJson<T = unknown>(apiPath: string, body?: unknown): Promise<T> {
    try {
      const headers = this.headers();
      const request: RequestInit = {
        method: "DELETE",
        headers,
      };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        request.body = JSON.stringify(body);
      }

      const response = await this.fetchFn(this.buildUrl(apiPath), request);
      await this.handleResponse(response);

      const responseBody = await response.text();
      return (responseBody ? JSON.parse(responseBody) : {}) as T;
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async postMultipart<T = unknown>(
    apiPath: string,
    formData: FormData,
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        ...(signal ? { signal, redirect: "error" as const } : {}),
        method: "POST",
        headers: this.headers(),
        body: formData,
      });
      await this.handleResponse(response);
      return (await response.json()) as T;
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async postJson<T = unknown>(apiPath: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        ...(signal ? { signal, redirect: "error" as const } : {}),
        method: "POST",
        headers: {
          ...this.headers(),
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      await this.handleResponse(response);
      return (await response.json()) as T;
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async patchJson<T = unknown>(apiPath: string, body?: unknown): Promise<T> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        method: "PATCH",
        headers: {
          ...this.headers(),
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      await this.handleResponse(response);
      return (await response.json()) as T;
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async getBytes(apiPath: string, signal?: AbortSignal): Promise<Buffer> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        method: "GET", headers: this.headers(), signal, redirect: "error",
      });
      await this.handleResponse(response);
      return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }

  async downloadFile(apiPath: string, outputPath: string): Promise<void> {
    try {
      const response = await this.fetchFn(this.buildUrl(apiPath), {
        method: "GET",
        headers: this.headers(),
      });
      await this.handleResponse(response);

      const arrayBuffer = await response.arrayBuffer();
      const dir = path.dirname(outputPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(arrayBuffer));
    } catch (err) {
      throw wrapNetworkError(err, this.serverUrl);
    }
  }
}

function extractErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body);
    if (parsed.error) return parsed.error;
  } catch {
    // not JSON
  }
  return "";
}

function extractErrorKey(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as { errorKey?: unknown };
    return typeof parsed.errorKey === "string" ? parsed.errorKey : undefined;
  } catch {
    return undefined;
  }
}

function wrapNetworkError(err: unknown, serverUrl: string): Error {
  if (err instanceof ApiError) return err;
  if (err instanceof TypeError && err.message === "fetch failed") {
    return new ApiError(
      `Cannot connect to server at ${serverUrl}. Run "pa config set serverUrl <url>" to configure.`,
      0,
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

function extractField(body: string, field: string): string | undefined {
  try {
    const parsed = JSON.parse(body);
    const value = parsed[field] ?? (["taskId", "sessionId"].includes(field) ? parsed.details?.[field] : undefined);
    return typeof value === "string" ? value : undefined;
  } catch { return undefined; }
}
