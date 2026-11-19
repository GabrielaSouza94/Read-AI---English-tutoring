import { describe, expect, it } from "vitest";

import {
  ConfigError,
  loadAdminConfig,
  findConfigProblems,
  loadConfig,
  loadLangSmithConfig,
  loadMonitoringConfig,
  loadPrivacyConfig,
  loadScoringConfig,
  loadStartConfig,
} from "./config";

const VALID = {
  DEEPGRAM_API_KEY: "dg-key",
  AZURE_SPEECH_KEY: "az-key",
  AZURE_SPEECH_REGION: "eastus",
  GEMINI_API_KEY: "gm-key",
  LANGSMITH_API_KEY: "ls-key",
  TURNSTILE_SITE_KEY: "ts-site",
  TURNSTILE_SECRET_KEY: "ts-secret",
  IP_HASH_SALT: "salt",
  RESEND_API_KEY: "re-key",
  DAILY_STT_MINUTES_CAP: "80",
  RETENTION_DAYS: "90",
  PRIVACY_CONTACT_EMAIL: "privacy@example.com",
  ALERT_EMAIL: "owner@example.com",
  LANGSMITH_PROJECT: "read-ai-local",
  LANGSMITH_FEEDBACK_PROMPT_ID: "read-ai-feedback:staging",
};

function without(name: keyof typeof VALID): Record<string, unknown> {
  return Object.fromEntries(Object.entries(VALID).filter(([key]) => key !== name));
}

describe("loadConfig", () => {
  it("returns typed settings when everything is present", () => {
    const config = loadConfig(VALID);
    expect(config.deepgramApiKey).toBe("dg-key");
    expect(config.azureSpeechRegion).toBe("eastus");
    expect(config.dailySttMinutesCap).toBe(80);
    expect(config.retentionDays).toBe(90);
    expect(config.privacyContactEmail).toBe("privacy@example.com");
    expect(config.alertEmail).toBe("owner@example.com");
  });

  it("accepts numbers given as numbers", () => {
    const config = loadConfig({ ...VALID, DAILY_STT_MINUTES_CAP: 40, RETENTION_DAYS: 30 });
    expect(config.dailySttMinutesCap).toBe(40);
    expect(config.retentionDays).toBe(30);
  });

  it("throws a clear error naming a missing variable", () => {
    expect(() => loadConfig(without("DEEPGRAM_API_KEY"))).toThrow(ConfigError);
    expect(() => loadConfig(without("DEEPGRAM_API_KEY"))).toThrow(
      "Invalid configuration: DEEPGRAM_API_KEY is missing",
    );
  });

  it("lists every problem at once", () => {
    const source = { ...without("GEMINI_API_KEY"), RETENTION_DAYS: "ninety" };
    try {
      loadConfig(source);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).problems).toEqual([
        "GEMINI_API_KEY is missing",
        "RETENTION_DAYS must be a positive whole number",
      ]);
    }
  });

  it("treats empty and whitespace-only values as missing", () => {
    expect(findConfigProblems({ ...VALID, IP_HASH_SALT: "", PRIVACY_CONTACT_EMAIL: "  " })).toEqual(
      ["IP_HASH_SALT is missing", "PRIVACY_CONTACT_EMAIL is missing"],
    );
  });

  it.each(["0", "-5", "1.5", "80 minutes"])("rejects %j as a daily cap", (value) => {
    expect(findConfigProblems({ ...VALID, DAILY_STT_MINUTES_CAP: value })).toEqual([
      "DAILY_STT_MINUTES_CAP must be a positive whole number",
    ]);
  });

  it("rejects a contact that is not an email address", () => {
    expect(findConfigProblems({ ...VALID, PRIVACY_CONTACT_EMAIL: "Gabriela" })).toEqual([
      "PRIVACY_CONTACT_EMAIL must be an email address",
    ]);
  });

  it("never puts a value in the error message", () => {
    const source = { ...without("AZURE_SPEECH_KEY"), RETENTION_DAYS: "secret-looking-value" };
    expect(() => loadConfig(source)).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret-looking-value") }),
    );
  });
});

describe("loadMonitoringConfig", () => {
  it("reads the alert settings", () => {
    expect(loadMonitoringConfig(VALID)).toEqual({
      dailySttMinutesCap: 80,
      alertEmail: "owner@example.com",
      resendApiKey: "re-key",
    });
  });

  it("never throws when other settings are missing or invalid", () => {
    expect(
      loadMonitoringConfig({ ALERT_EMAIL: "not-an-email", DAILY_STT_MINUTES_CAP: "x" }),
    ).toEqual({ dailySttMinutesCap: 80, alertEmail: undefined, resendApiKey: undefined });
  });
});

describe("loadLangSmithConfig", () => {
  it("returns the key, project and prompt id", () => {
    expect(loadLangSmithConfig(VALID)).toEqual({
      apiKey: "ls-key",
      project: "read-ai-local",
      feedbackPromptId: "read-ai-feedback:staging",
    });
  });

  it("ignores unrelated settings but names its own missing ones, without values", () => {
    const source = { LANGSMITH_API_KEY: "ls-key" };
    expect(() => loadLangSmithConfig(source)).toThrow(
      "LANGSMITH_PROJECT is missing; LANGSMITH_FEEDBACK_PROMPT_ID is missing",
    );
    expect(() => loadLangSmithConfig({})).not.toThrow("ls-key");
  });
});

describe("loadPrivacyConfig", () => {
  it("returns the contact email and retention period, ignoring missing secrets", () => {
    expect(
      loadPrivacyConfig({ PRIVACY_CONTACT_EMAIL: "privacy@example.com", RETENTION_DAYS: "90" }),
    ).toEqual({ contactEmail: "privacy@example.com", retentionDays: 90 });
  });

  it("rejects a missing or invalid email and retention period", () => {
    expect(() => loadPrivacyConfig({ PRIVACY_CONTACT_EMAIL: "nope", RETENTION_DAYS: "0" })).toThrow(
      "PRIVACY_CONTACT_EMAIL must be an email address; RETENTION_DAYS must be a positive whole number",
    );
  });
});

describe("loadStartConfig", () => {
  it("returns the Turnstile keys, salt, retention and speech cap, ignoring other secrets", () => {
    expect(
      loadStartConfig({
        TURNSTILE_SITE_KEY: "ts-site",
        TURNSTILE_SECRET_KEY: "ts-secret",
        IP_HASH_SALT: "salt",
        RETENTION_DAYS: "90",
        DAILY_STT_MINUTES_CAP: 80,
      }),
    ).toEqual({
      turnstileSiteKey: "ts-site",
      turnstileSecretKey: "ts-secret",
      ipHashSalt: "salt",
      retentionDays: 90,
      dailySttMinutesCap: 80,
    });
  });

  it("names every problem without printing values", () => {
    expect(() => loadStartConfig({ TURNSTILE_SITE_KEY: "ts-site", RETENTION_DAYS: "x" })).toThrow(
      "Invalid configuration: TURNSTILE_SECRET_KEY is missing; IP_HASH_SALT is missing; RETENTION_DAYS must be a positive whole number; DAILY_STT_MINUTES_CAP must be a positive whole number",
    );
  });
});

describe("loadScoringConfig", () => {
  it('turns the stub scorer on only for the exact value "true", and never in production', () => {
    expect(loadScoringConfig({ STUB_SCORER: "true", APP_ENV: "staging" })).toEqual({
      stubScorer: true,
    });
    expect(loadScoringConfig({ STUB_SCORER: "TRUE", APP_ENV: "staging" }).stubScorer).toBe(false);
    expect(loadScoringConfig({ STUB_SCORER: "1", APP_ENV: "local" }).stubScorer).toBe(false);
    expect(loadScoringConfig({ APP_ENV: "local" }).stubScorer).toBe(false);
    expect(loadScoringConfig({ STUB_SCORER: "true", APP_ENV: "production" }).stubScorer).toBe(
      false,
    );
  });
});

describe("loadAdminConfig", () => {
  it("returns the IP hash salt, and names it without its value when missing", () => {
    expect(loadAdminConfig({ IP_HASH_SALT: " salt-value " })).toEqual({ ipHashSalt: "salt-value" });
    expect(() => loadAdminConfig({})).toThrow(ConfigError);
    expect(() => loadAdminConfig({ IP_HASH_SALT: "" })).toThrow(/IP_HASH_SALT is missing/);
  });
});
