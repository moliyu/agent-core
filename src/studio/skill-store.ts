import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getCurrentPackageVersion } from "../runtime/managed-runtime.js";
import type {
  CreateWorkspaceSkillInput,
  SkillImportFileEntry,
  SkillImportResult,
  WorkspaceSkill,
} from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SKILL_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const BUILTIN_SKILLS_MANIFEST_FILE = ".oasis-builtin-skills.json";
export const STUDIO_BUILTIN_SKILL_IDS = ["oasis-groovy"] as const;
export const DEPRECATED_BUILTIN_SKILL_IDS = ["oasis-bs-groovy"] as const;

const STUDIO_BUILTIN_SKILL_ID_SET = new Set<string>(STUDIO_BUILTIN_SKILL_IDS);
const IGNORED_COPY_NAMES = new Set([".git", "node_modules", ".DS_Store"]);

let cachedBuiltInSkillsDir: string | null = null;

/**
 * 定位内置 templates/skills 目录（兼容 src/ 与 dist/ 两种运行路径）
 */
export function getBuiltInSkillsDir(): string {
  if (cachedBuiltInSkillsDir && fs.existsSync(cachedBuiltInSkillsDir)) {
    return cachedBuiltInSkillsDir;
  }
  const candidates = [
    path.resolve(__dirname, "../../templates/skills"),
    path.resolve(__dirname, "../../../templates/skills"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      cachedBuiltInSkillsDir = dir;
      return dir;
    }
  }
  return candidates[0];
}

/**
 * 列出指定内置技能模板目录中属于 Studio 内置白名单的合法技能 ID
 */
export function listBuiltInSkillIds(builtinSkillsDir: string = getBuiltInSkillsDir()): string[] {
  if (!fs.existsSync(builtinSkillsDir)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(builtinSkillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const ids: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!STUDIO_BUILTIN_SKILL_ID_SET.has(entry.name)) continue;
    if (!isValidSkillId(entry.name)) continue;
    const skillFile = path.join(builtinSkillsDir, entry.name, "SKILL.md");
    try {
      if (fs.statSync(skillFile).isFile()) {
        ids.push(entry.name);
      }
    } catch {
      // ignore missing SKILL.md
    }
  }
  return ids.sort((a, b) => a.localeCompare(b));
}

/**
 * 清理目标技能目录中已废弃的内置技能目录
 */
export function cleanDeprecatedBuiltinSkills(
  targetSkillsDir: string,
  extraDeprecatedIds: readonly string[] = [],
  keepIds: ReadonlySet<string> = new Set()
): string[] {
  const root = path.resolve(targetSkillsDir);
  if (!fs.existsSync(root)) return [];
  const toRemove = new Set<string>([...DEPRECATED_BUILTIN_SKILL_IDS, ...extraDeprecatedIds]);
  const removed: string[] = [];
  for (const id of toRemove) {
    if (keepIds.has(id) || !isValidSkillId(id)) continue;
    const target = path.resolve(root, id);
    if (!target.startsWith(root + path.sep)) continue;
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(id);
    }
  }
  return removed.sort((a, b) => a.localeCompare(b));
}

export interface BuiltinSkillsManifest {
  version: string;
  ids: string[];
}

export interface SyncBuiltinSkillsResult {
  synced: boolean;
  version: string;
  ids: string[];
  removed: string[];
}

export interface StudioSkillStoreOptions {
  /** 仅用于测试：覆写内置技能模板目录 */
  builtinSkillsDir?: string;
  /** 仅用于测试：覆写当前包版本号 */
  packageVersion?: string;
  /** 构造时是否自动同步内置技能，默认 true */
  autoSyncBuiltin?: boolean;
}

export class SkillStoreError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "SkillStoreError";
    this.statusCode = statusCode;
  }
}

export function isValidSkillId(id: string): boolean {
  return typeof id === "string" && SKILL_ID_REGEX.test(id);
}

export function sanitizeSkillIdCandidate(raw: string): string {
  const cleaned = (raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
  return cleaned;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
    return inner.replace(/''/g, "'");
  }
  return trimmed;
}

function formatYamlScalar(value: string): string {
  const clean = (value || "").replace(/\r?\n/g, " ").trim();
  if (!clean) return '""';
  if (/[:#[\]{}&*!|>'"%@`,?]|^\s|\s$/.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return clean;
}

export function parseSkillFrontmatter(content: string): {
  name?: string;
  description?: string;
} {
  const text = (content || "").replace(/^\uFEFF/, "");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};

  const block = match[1];
  const lines = block.split(/\r?\n/);
  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^(name|description)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rest = kv[2].trim();

    let value = "";
    if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
      const collected: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i++;
        collected.push(lines[i].trim());
      }
      value = collected.join(rest.startsWith(">") ? " " : "\n").trim();
    } else {
      value = unquoteYamlValue(rest);
    }

    if (key === "name" && value) {
      name = value;
    } else if (key === "description" && value) {
      description = value;
    }
  }

  return { name, description };
}

export function assembleSkillMarkdown(input: {
  id: string;
  name?: string;
  description?: string;
  body?: string;
}): string {
  const name = (input.name || input.id).trim();
  const description = (input.description || "").trim();
  const body = (input.body || "").trim();
  const frontmatter = [
    "---",
    `name: ${formatYamlScalar(name)}`,
    `description: ${formatYamlScalar(description)}`,
    "---",
  ].join("\n");
  return body ? `${frontmatter}\n\n${body}\n` : `${frontmatter}\n`;
}

function expandHomePath(rawPath: string): string {
  const trimmed = (rawPath || "").trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function countExtraFiles(dirPath: string, rootDir: string): number {
  let count = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (IGNORED_COPY_NAMES.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      count += countExtraFiles(full, rootDir);
    } else if (entry.isFile()) {
      if (dirPath === rootDir && entry.name === "SKILL.md") continue;
      count += 1;
    }
  }
  return count;
}

function copyDirectoryRecursive(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_COPY_NAMES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const stat = fs.lstatSync(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (stat.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function normalizeImportRelPath(rawRel: string): string | null {
  const normalized = (rawRel || "").replace(/\\/g, "/").replace(/^\.\/+/, "").trim();
  if (!normalized || normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return null;
  }
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  for (const seg of parts) {
    if (seg === "." || seg === ".." || seg.includes("\0")) {
      return null;
    }
  }
  return parts.join("/");
}

export class StudioSkillStore {
  private readonly workspaceDir: string;
  private readonly skillsRoot: string;
  private readonly builtinSkillsDir: string;
  private readonly packageVersion: string;
  private builtinSkillIds: Set<string>;

  constructor(workspaceDir: string, options: StudioSkillStoreOptions = {}) {
    this.workspaceDir = path.resolve(workspaceDir);
    this.skillsRoot = path.resolve(this.workspaceDir, ".agents", "skills");
    this.builtinSkillsDir = options.builtinSkillsDir
      ? path.resolve(options.builtinSkillsDir)
      : getBuiltInSkillsDir();
    this.packageVersion = options.packageVersion ?? getCurrentPackageVersion();
    this.builtinSkillIds = new Set(listBuiltInSkillIds(this.builtinSkillsDir));
    if (options.autoSyncBuiltin !== false) {
      this.syncBuiltinSkills();
    }
  }

  public getSkillsRoot(): string {
    return this.skillsRoot;
  }

  public isBuiltinSkill(id: string): boolean {
    return this.builtinSkillIds.has(id);
  }

  private getManifestPath(): string {
    return path.join(this.skillsRoot, BUILTIN_SKILLS_MANIFEST_FILE);
  }

  private readBuiltinManifest(): BuiltinSkillsManifest | null {
    const manifestPath = this.getManifestPath();
    if (!fs.existsSync(manifestPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.version !== "string" ||
        !Array.isArray(parsed.ids)
      ) {
        return null;
      }
      const ids = parsed.ids
        .filter((x: unknown): x is string => typeof x === "string" && isValidSkillId(x))
        .sort((a: string, b: string) => a.localeCompare(b));
      return { version: parsed.version, ids };
    } catch {
      return null;
    }
  }

  public syncBuiltinSkills(): SyncBuiltinSkillsResult {
    const builtinIds = listBuiltInSkillIds(this.builtinSkillsDir);
    this.builtinSkillIds = new Set(builtinIds);
    if (builtinIds.length === 0 && !fs.existsSync(this.builtinSkillsDir)) {
      return { synced: false, version: this.packageVersion, ids: [], removed: [] };
    }

    const manifest = this.readBuiltinManifest();
    const prevIds = manifest ? manifest.ids : [];
    const staleIds = new Set<string>([
      ...DEPRECATED_BUILTIN_SKILL_IDS,
      ...prevIds.filter((id) => !this.builtinSkillIds.has(id)),
    ]);

    const versionChanged = !manifest || manifest.version !== this.packageVersion;
    const idsChanged =
      !manifest ||
      manifest.ids.length !== builtinIds.length ||
      manifest.ids.some((id, idx) => id !== builtinIds[idx]);
    const missingBuiltinDir = builtinIds.some((id) => {
      const skillFile = path.join(this.skillsRoot, id, "SKILL.md");
      try {
        return !fs.statSync(skillFile).isFile();
      } catch {
        return true;
      }
    });
    const hasStaleDir = Array.from(staleIds).some((id) => {
      if (this.builtinSkillIds.has(id) || !isValidSkillId(id)) return false;
      return fs.existsSync(path.join(this.skillsRoot, id));
    });

    if (!versionChanged && !idsChanged && !missingBuiltinDir && !hasStaleDir) {
      return { synced: false, version: this.packageVersion, ids: builtinIds, removed: [] };
    }

    fs.mkdirSync(this.skillsRoot, { recursive: true });

    for (const id of builtinIds) {
      const srcDir = path.join(this.builtinSkillsDir, id);
      const destDir = this.assertWithinSkillsRoot(path.join(this.skillsRoot, id));
      if (fs.existsSync(destDir)) {
        fs.rmSync(destDir, { recursive: true, force: true });
      }
      copyDirectoryRecursive(srcDir, destDir);
    }

    const removed = cleanDeprecatedBuiltinSkills(
      this.skillsRoot,
      prevIds,
      this.builtinSkillIds
    );

    const nextManifest: BuiltinSkillsManifest = {
      version: this.packageVersion,
      ids: builtinIds,
    };
    fs.writeFileSync(
      this.getManifestPath(),
      `${JSON.stringify(nextManifest, null, 2)}\n`,
      "utf-8"
    );

    return {
      synced: true,
      version: this.packageVersion,
      ids: builtinIds,
      removed,
    };
  }

  private assertWithinSkillsRoot(targetPath: string): string {
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(this.skillsRoot + path.sep)) {
      throw new SkillStoreError("检测到非法路径穿越，已拒绝访问", 400);
    }
    return resolved;
  }

  private resolveSkillDir(id: string): string {
    if (!isValidSkillId(id)) {
      throw new SkillStoreError(
        "Skill 标识仅允许字母、数字开头，且只能包含字母、数字、点、下划线或连字符（最长 64 字符）",
        400
      );
    }
    return this.assertWithinSkillsRoot(path.join(this.skillsRoot, id));
  }

  private readSkillFromDir(id: string, skillDir: string): WorkspaceSkill | null {
    const skillFile = this.assertWithinSkillsRoot(path.join(skillDir, "SKILL.md"));
    let stat: fs.Stats;
    try {
      stat = fs.statSync(skillFile);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;

    const content = fs.readFileSync(skillFile, "utf-8");
    const meta = parseSkillFrontmatter(content);
    const isBuiltin = this.isBuiltinSkill(id);
    return {
      id,
      name: meta.name || id,
      description: meta.description || "",
      content,
      filePath: skillFile,
      extraFileCount: countExtraFiles(skillDir, skillDir),
      updatedAt: Math.round(stat.mtimeMs),
      source: isBuiltin ? "builtin" : "user",
      readonly: isBuiltin,
    };
  }

  public listSkills(): WorkspaceSkill[] {
    if (!fs.existsSync(this.skillsRoot)) return [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.skillsRoot, { withFileTypes: true });
    } catch {
      return [];
    }

    const skills: WorkspaceSkill[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory()) continue;
      if (!isValidSkillId(entry.name)) continue;
      const skillDir = this.assertWithinSkillsRoot(path.join(this.skillsRoot, entry.name));
      const skill = this.readSkillFromDir(entry.name, skillDir);
      if (skill) skills.push(skill);
    }
    skills.sort((a, b) => a.id.localeCompare(b.id));
    return skills;
  }

  public getSkill(id: string): WorkspaceSkill | null {
    if (!isValidSkillId(id)) return null;
    const skillDir = this.assertWithinSkillsRoot(path.join(this.skillsRoot, id));
    return this.readSkillFromDir(id, skillDir);
  }

  public createSkill(input: CreateWorkspaceSkillInput): WorkspaceSkill {
    const id = typeof input.id === "string" ? input.id.trim() : "";
    const skillDir = this.resolveSkillDir(id);
    if (this.isBuiltinSkill(id)) {
      throw new SkillStoreError(`Skill "${id}" 与内置技能同名，请更换其他名称`, 409);
    }
    const skillFile = this.assertWithinSkillsRoot(path.join(skillDir, "SKILL.md"));

    if (fs.existsSync(skillFile) || fs.existsSync(skillDir)) {
      throw new SkillStoreError(`Skill "${id}" 已存在`, 409);
    }

    const finalContent =
      typeof input.content === "string" && input.content.trim().length > 0
        ? input.content
        : assembleSkillMarkdown({
            id,
            name: input.name,
            description: input.description,
            body: input.body,
          });

    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(skillFile, finalContent, "utf-8");

    const created = this.readSkillFromDir(id, skillDir);
    if (!created) {
      throw new SkillStoreError("创建 Skill 后读取失败", 500);
    }
    return created;
  }

  public updateSkill(id: string, content: string): WorkspaceSkill {
    const skillDir = this.resolveSkillDir(id);
    if (this.isBuiltinSkill(id)) {
      throw new SkillStoreError(`内置 Skill "${id}" 为只读，随版本自动同步，禁止修改`, 403);
    }
    const skillFile = this.assertWithinSkillsRoot(path.join(skillDir, "SKILL.md"));
    if (!fs.existsSync(skillFile)) {
      throw new SkillStoreError(`未找到 Skill: ${id}`, 404);
    }
    if (typeof content !== "string") {
      throw new SkillStoreError("Skill 内容必须为字符串", 400);
    }
    fs.writeFileSync(skillFile, content, "utf-8");
    const updated = this.readSkillFromDir(id, skillDir);
    if (!updated) {
      throw new SkillStoreError("更新 Skill 后读取失败", 500);
    }
    return updated;
  }

  public deleteSkill(id: string): void {
    const skillDir = this.resolveSkillDir(id);
    if (this.isBuiltinSkill(id)) {
      throw new SkillStoreError(`内置 Skill "${id}" 为只读，随版本自动同步，禁止删除`, 403);
    }
    if (!fs.existsSync(skillDir)) {
      throw new SkillStoreError(`未找到 Skill: ${id}`, 404);
    }
    fs.rmSync(skillDir, { recursive: true, force: true });
  }

  public importFromPath(sourcePath: string, overwrite = false): SkillImportResult {
    const raw = typeof sourcePath === "string" ? sourcePath.trim() : "";
    if (!raw) {
      throw new SkillStoreError("请提供本地路径", 400);
    }

    const expanded = expandHomePath(raw);
    const resolvedSource = path.resolve(expanded);
    if (!fs.existsSync(resolvedSource)) {
      throw new SkillStoreError(`路径不存在: ${raw}`, 404);
    }

    const stat = fs.statSync(resolvedSource);
    let candidateDirs: string[] = [];

    if (stat.isFile()) {
      if (path.basename(resolvedSource) !== "SKILL.md") {
        throw new SkillStoreError("指定文件不是 SKILL.md", 400);
      }
      candidateDirs = [path.dirname(resolvedSource)];
    } else if (stat.isDirectory()) {
      const directSkillFile = path.join(resolvedSource, "SKILL.md");
      if (fs.existsSync(directSkillFile) && fs.statSync(directSkillFile).isFile()) {
        candidateDirs = [resolvedSource];
      } else {
        const entries = fs.readdirSync(resolvedSource, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || IGNORED_COPY_NAMES.has(entry.name)) continue;
          const subDir = path.join(resolvedSource, entry.name);
          const subSkill = path.join(subDir, "SKILL.md");
          if (fs.existsSync(subSkill) && fs.statSync(subSkill).isFile()) {
            candidateDirs.push(subDir);
          }
        }
      }
    } else {
      throw new SkillStoreError("仅支持导入目录或 SKILL.md 文件", 400);
    }

    if (candidateDirs.length === 0) {
      throw new SkillStoreError("指定路径下未找到包含 SKILL.md 的 Skill 目录", 400);
    }

    const resolvedCandidates: Array<{ srcDir: string; rawId: string; id: string }> = [];
    for (const srcDir of candidateDirs) {
      const rawId = path.basename(srcDir);
      const id = isValidSkillId(rawId) ? rawId : sanitizeSkillIdCandidate(rawId);
      if (isValidSkillId(id) && this.isBuiltinSkill(id)) {
        throw new SkillStoreError(`导入的 Skill "${id}" 与内置技能同名，请改名后重试`, 409);
      }
      resolvedCandidates.push({ srcDir, rawId, id });
    }

    fs.mkdirSync(this.skillsRoot, { recursive: true });
    const imported: string[] = [];
    const skipped: string[] = [];

    for (const { srcDir, rawId, id } of resolvedCandidates) {
      if (!isValidSkillId(id)) {
        skipped.push(rawId);
        continue;
      }

      const destDir = this.resolveSkillDir(id);
      if (path.resolve(srcDir) === destDir) {
        skipped.push(id);
        continue;
      }

      if (fs.existsSync(destDir)) {
        if (!overwrite) {
          skipped.push(id);
          continue;
        }
        fs.rmSync(destDir, { recursive: true, force: true });
      }

      copyDirectoryRecursive(srcDir, destDir);
      imported.push(id);
    }

    return { imported, skipped };
  }

  public importFromFiles(
    input: { skillId?: string; files: SkillImportFileEntry[] },
    overwrite = false
  ): SkillImportResult {
    const files = Array.isArray(input?.files) ? input.files : [];
    if (files.length === 0) {
      throw new SkillStoreError("未选择任何文件", 400);
    }

    const normalizedFiles: Array<{ relPath: string; content: string }> = [];
    for (const f of files) {
      if (!f || typeof f.relativePath !== "string" || typeof f.content !== "string") {
        continue;
      }
      const rel = normalizeImportRelPath(f.relativePath);
      if (!rel) {
        throw new SkillStoreError(`检测到非法文件路径: ${f.relativePath}`, 400);
      }
      const segments = rel.split("/");
      if (segments.some((seg) => IGNORED_COPY_NAMES.has(seg))) {
        continue;
      }
      normalizedFiles.push({ relPath: rel, content: f.content });
    }

    if (normalizedFiles.length === 0) {
      throw new SkillStoreError("上传的文件列表中没有有效文件", 400);
    }

    const skillMdEntries = normalizedFiles.filter(
      (f) => f.relPath === "SKILL.md" || f.relPath.endsWith("/SKILL.md")
    );
    if (skillMdEntries.length === 0) {
      throw new SkillStoreError("上传的文件中必须包含 SKILL.md", 400);
    }

    // 按 SKILL.md 所在前缀分组，支持单文件、单 Skill 文件夹、以及包含多个 Skill 的父目录
    const explicitId =
      typeof input.skillId === "string" && input.skillId.trim()
        ? input.skillId.trim()
        : undefined;
    if (explicitId && !isValidSkillId(explicitId)) {
      throw new SkillStoreError(
        "Skill 标识仅允许字母、数字开头，且只能包含字母、数字、点、下划线或连字符（最长 64 字符）",
        400
      );
    }

    const groups = new Map<string, Array<{ subPath: string; content: string }>>();

    if (skillMdEntries.length === 1 && skillMdEntries[0].relPath === "SKILL.md") {
      const meta = parseSkillFrontmatter(skillMdEntries[0].content);
      const inferredId = explicitId || sanitizeSkillIdCandidate(meta.name || "");
      if (!isValidSkillId(inferredId)) {
        throw new SkillStoreError(
          "无法从 SKILL.md 识别合法的 Skill 标识，请填写 Skill 标识或确认 frontmatter 中的 name",
          400
        );
      }
      groups.set(
        inferredId,
        normalizedFiles.map((f) => ({ subPath: f.relPath, content: f.content }))
      );
    } else {
      for (const entry of skillMdEntries) {
        const prefix =
          entry.relPath === "SKILL.md"
            ? ""
            : entry.relPath.slice(0, entry.relPath.length - "/SKILL.md".length);
        const dirName = prefix ? prefix.split("/").pop() || "" : "";
        const meta = parseSkillFrontmatter(entry.content);
        const candidateId =
          skillMdEntries.length === 1 && explicitId
            ? explicitId
            : isValidSkillId(dirName)
              ? dirName
              : sanitizeSkillIdCandidate(meta.name || dirName);

        if (!isValidSkillId(candidateId)) {
          throw new SkillStoreError(
            `无法为 "${entry.relPath}" 识别合法的 Skill 标识`,
            400
          );
        }

        const matchedFiles = normalizedFiles
          .filter((f) =>
            prefix ? f.relPath === `${prefix}/SKILL.md` || f.relPath.startsWith(`${prefix}/`) : true
          )
          .map((f) => ({
            subPath: prefix ? f.relPath.slice(prefix.length + 1) : f.relPath,
            content: f.content,
          }));
        groups.set(candidateId, matchedFiles);
      }
    }

    for (const id of groups.keys()) {
      if (this.isBuiltinSkill(id)) {
        throw new SkillStoreError(`导入的 Skill "${id}" 与内置技能同名，请改名后重试`, 409);
      }
    }

    fs.mkdirSync(this.skillsRoot, { recursive: true });
    const imported: string[] = [];
    const skipped: string[] = [];

    for (const [id, entries] of groups.entries()) {
      const destDir = this.resolveSkillDir(id);
      if (fs.existsSync(destDir)) {
        if (!overwrite) {
          skipped.push(id);
          continue;
        }
        fs.rmSync(destDir, { recursive: true, force: true });
      }

      fs.mkdirSync(destDir, { recursive: true });
      for (const file of entries) {
        const destFile = this.assertWithinSkillsRoot(path.join(destDir, file.subPath));
        if (!destFile.startsWith(destDir + path.sep)) {
          throw new SkillStoreError("检测到非法文件路径，已拒绝写入", 400);
        }
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, file.content, "utf-8");
      }
      imported.push(id);
    }

    return { imported, skipped };
  }
}
