import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { expandEnvVars, classifyTarget } from "./route";

describe("exec-app target classification & env expansion (K13)", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("expands Windows %LOCALAPPDATA% properly on win32", () => {
    process.env.LOCALAPPDATA = "C:\\Users\\testuser\\AppData\\Local";
    if (process.platform === "win32") {
      const input = "%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe";
      const expanded = expandEnvVars(input);
      expect(expanded).toBe("C:\\Users\\testuser\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe");
    }
  });

  it("classifies expanded Windows exe path as path", () => {
    process.env.LOCALAPPDATA = "C:\\Users\\testuser\\AppData\\Local";
    if (process.platform === "win32") {
      const result = classifyTarget("%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe");
      expect(result.kind).toBe("path");
      if (result.kind === "path") {
        expect(result.value).toBe("C:\\Users\\testuser\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe");
      }
    }
  });

  it("correctly identifies allowed URL schemes", () => {
    const kakao = classifyTarget("kakaotalk://open");
    expect(kakao.kind).toBe("url");

    const notion = classifyTarget("notion://workspace");
    expect(notion.kind).toBe("url");

    const web = classifyTarget("https://github.com");
    expect(web.kind).toBe("url");
  });

  it("rejects forbidden executable extensions", () => {
    const script = classifyTarget("C:\\Tools\\run.bat");
    expect(script.kind).toBe("invalid");
  });

  it("does not expand secret environment variables", () => {
    process.env.GEMINI_API_KEY = "super-secret-api-key";
    process.env.SESSION_ENCRYPTION_SECRET = "super-secret-session";
    const input =
      process.platform === "win32"
        ? "https://example.com/?k=%GEMINI_API_KEY%&s=%SESSION_ENCRYPTION_SECRET%"
        : "https://example.com/?k=$GEMINI_API_KEY&s=$SESSION_ENCRYPTION_SECRET";
    const expanded = expandEnvVars(input);
    expect(expanded).not.toContain("super-secret-api-key");
    expect(expanded).not.toContain("super-secret-session");
  });

  it("rejects Windows UNC network paths", () => {
    const unc = classifyTarget("\\\\evil-host\\share\\payload.exe");
    expect(unc.kind).toBe("invalid");
  });
});
