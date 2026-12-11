import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const FIXED_USER_DATA_DIR_NAME = ".oasis-agent-profile";

export interface OasisEditorConfig {
  /** 编辑器默认打开的 URL 地址，如 'https://sitsprint18ide.tranzvision.com.cn/' */
  url?: string;
  /** 编辑器自动登录用户名（可选） */
  username?: string;
  /** 编辑器自动登录密码（可选） */
  password?: string;
}

export interface OasisPreviewConfig {
  /** 是否在完成整页搭建后自动保存并在真实应用/预览页验收，默认 false（仅操作 IDE 画布，除非用户当次明确要求保存或预览）；设为 true 时允许在端到端交付整页后自动保存并验收 */
  auto?: boolean;
  /** 默认预览应用或预览页 URL（可选，如 'https://.../app/demoapp/dashboard?ac=demoapp'） */
  url?: string;
  /** 默认预览应用名称或 code（可选，不填时运行时动态查询） */
  defaultApp?: string;
  /** 系统管理后台地址（可选，不填时在需要挂载菜单时自动推导或动态发现） */
  adminUrl?: string;
}

export interface OasisMigrationConfig {
  /** 默认目标迁移项目 ID（可选；仅作为 manage_migration_project 批量同步时的默认目标，不触发隐式自动写入） */
  projectId?: string;
  /** 默认目标迁移项目名称（可选；仅作为 manage_migration_project 批量同步时的默认目标，不触发隐式自动写入） */
  projectName?: string;
}

export interface OasisWorkspaceConfig {
  /** Chrome 远程调试端口，默认 9222 */
  port?: number;
  /** 目标页面 URL 匹配关键字或正则表达式，如 'oasis', 'ecrm' */
  urlMatch?: string;
  /** Oasis IDE 编辑器连接与自动登录配置 */
  editor?: OasisEditorConfig;
  /** 自动保存与真实应用预览配置 */
  preview?: OasisPreviewConfig;
  /** 默认目标迁移项目配置（可选；仅作为收尾批量确认同步时的默认目标，写工具不再隐式写入远端） */
  migration?: OasisMigrationConfig;
  /** 自举生成的组件 TypeScript 规范存放目录，默认 'components' */
  componentsDir?: string;
  /** 业务预设配置存放目录，默认 'presets' */
  presetsDir?: string;
}

export interface ResolvedOasisWorkspaceConfig {
  port: number;
  urlMatch: string;
  editor: Required<OasisEditorConfig>;
  preview: Required<OasisPreviewConfig>;
  migration: Required<OasisMigrationConfig>;
  componentsDir: string;
  presetsDir: string;
}

export const DEFAULT_CONFIG: ResolvedOasisWorkspaceConfig = {
  port: 9222,
  urlMatch: "oasis",
  editor: {
    url: "",
    username: "",
    password: "",
  },
  preview: {
    auto: false,
    url: "",
    defaultApp: "",
    adminUrl: "",
  },
  migration: {
    projectId: "",
    projectName: "",
  },
  componentsDir: "components",
  presetsDir: "presets",
};

export class WorkspaceContext {
  public readonly rootDir: string;
  public config: ResolvedOasisWorkspaceConfig;

  constructor(rootDir: string, config?: OasisWorkspaceConfig) {
    this.rootDir = path.resolve(rootDir);
    this.config = {
      ...DEFAULT_CONFIG,
      ...(config || {}),
      editor: {
        ...DEFAULT_CONFIG.editor,
        ...(config?.editor || {}),
      },
      preview: {
        ...DEFAULT_CONFIG.preview,
        ...(config?.preview || {}),
      },
      migration: {
        ...DEFAULT_CONFIG.migration,
        ...(config?.migration || {}),
      },
    };
  }

  /**
   * 从当前工作目录或指定目录加载 oasis.config.json（不再向上级目录递归，避免被父级残留配置劫持）
   */
  public static findAndLoad(startDir: string = process.cwd()): WorkspaceContext {
    const current = path.resolve(startDir);
    const configPath = path.join(current, "oasis.config.json");
    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, "utf-8");
        const parsed = JSON.parse(raw);
        return new WorkspaceContext(current, parsed);
      } catch (e: any) {
        console.warn(`[agent-core] 无法解析 ${configPath}，使用默认配置: ${e.message}`);
        return new WorkspaceContext(current);
      }
    }

    // 未找到，以 startDir 为工作区
    return new WorkspaceContext(current);
  }

  /**
   * 判断当前目录是否已初始化为 Oasis 工作区（存在 oasis.config.json）
   */
  public isInitialized(): boolean {
    return fs.existsSync(path.join(this.rootDir, "oasis.config.json"));
  }

  /**
   * 返回非工作区时的统一提示信息
   */
  public getUninitializedErrorMessage(): string {
    return `当前目录 (${this.rootDir}) 尚未初始化为 Oasis 工作区（未找到 oasis.config.json）。请先在该目录下运行 \`agent-core init\` 初始化。`;
  }

  /**
   * 获取组件代码资产目录绝对路径
   */
  public getComponentsDir(): string {
    const dir = path.resolve(this.rootDir, this.config.componentsDir);
    if (this.isInitialized() && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  /**
   * 获取预设配置目录绝对路径
   */
  public getPresetsDir(): string {
    const dir = path.resolve(this.rootDir, this.config.presetsDir);
    if (this.isInitialized() && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  /**
   * 获取独立 Chrome Profile 的绝对路径（固定为家目录下的 ~/.oasis-agent-profile，不开放配置）
   */
  public getUserDataDir(): string {
    const dir = path.join(os.homedir(), FIXED_USER_DATA_DIR_NAME);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }
}
