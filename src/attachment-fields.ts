/**
 * 取数字段列名：九列默认英文，用户在编辑弹窗「高级 → 字段名称」里逐项手填。
 *
 * 旧数据里的顶层 fieldNames / attachmentSync.fieldNames / attachmentSync.attachmentField
 * 覆盖继续生效（允许中文源表手填列名），升级后不会读不到附件；不再提供一键三语预设。
 * updatedTime 缺省为 `UpdatedIn`（当前插件的服务端日期过滤列名），保证未开附件的
 * 现有源零回归；需要脚本口径的 `UpdatedTime` 由用户在高级设置里手填。
 */
import type {
	AttachmentSyncConfig,
	FetchSourceSetting,
	ResolvedAttachmentConfig,
	ResolvedFieldNames,
} from "./types";

/** 缺省列名（未配置时逐项回退）。 */
export const DEFAULT_FIELD_NAMES: ResolvedFieldNames = {
	title: "Title",
	md: "MD",
	subFolder: "SubFolder",
	extension: "Extension",
	updatedTime: "UpdatedIn",
	attachment: "Attachment",
	chunks: "AttachmentChunks",
	size: "AttachmentSize",
	hash: "AttachmentHash",
};

/**
 * 解析逐源字段列名：顶层 fieldNames 与 attachmentSync.fieldNames 两级覆盖，
 * 后者优先；只接受默认键白名单里的非空字符串，返回新对象不共享常量引用。
 */
export function resolveFieldNames(
	source?: FetchSourceSetting | null
): ResolvedFieldNames {
	const result = { ...DEFAULT_FIELD_NAMES };
	if (!source) return result;
	const layers = [source.fieldNames, source.attachmentSync?.fieldNames];
	for (const overrides of layers) {
		if (!overrides) continue;
		for (const key of Object.keys(DEFAULT_FIELD_NAMES) as Array<
			keyof ResolvedFieldNames
		>) {
			const value = (overrides as Record<string, unknown>)[key];
			if (typeof value === "string" && value.trim() !== "") {
				result[key] = value;
			}
		}
	}
	const attachmentField = source.attachmentSync?.attachmentField;
	if (typeof attachmentField === "string" && attachmentField.trim() !== "") {
		result.attachment = attachmentField;
	}
	return result;
}

/** 不可变更新：设置单个字段列名；trim 后空串表示删除该覆盖（回退默认）。 */
export function setFieldName(
	source: FetchSourceSetting,
	key: keyof ResolvedFieldNames,
	value: string
): FetchSourceSetting {
	const fieldNames = { ...(source.fieldNames || {}) };
	const trimmed = value.trim();
	if (trimmed) {
		fieldNames[key] = trimmed;
	} else {
		delete fieldNames[key];
	}
	return { ...source, fieldNames };
}

/** 不可变更新：设置附件格列名（写入 attachmentSync.attachmentField）。 */
export function setAttachmentField(
	source: FetchSourceSetting,
	value: string
): FetchSourceSetting {
	const attachmentSync: AttachmentSyncConfig = {
		...(source.attachmentSync || { enabled: false }),
	};
	const trimmed = value.trim();
	if (trimmed) {
		attachmentSync.attachmentField = trimmed;
	} else {
		delete attachmentSync.attachmentField;
	}
	return { ...source, attachmentSync };
}

/** 解析附件配置：默认关；字段列名走 resolveFieldNames()。 */
export function resolveAttachmentConfig(
	source?: FetchSourceSetting | null
): ResolvedAttachmentConfig {
	const raw = source && source.attachmentSync;
	return {
		enabled: raw ? raw.enabled === true : false,
		skipDownload: raw ? raw.skipDownload === true : false,
		fieldNames: resolveFieldNames(source),
	};
}

/** 不可变更新：开启 / 关闭附件下载，保留已有子字段。 */
export function setAttachmentEnabled(
	source: FetchSourceSetting,
	enabled: boolean
): FetchSourceSetting {
	const attachmentSync: AttachmentSyncConfig = {
		...(source.attachmentSync || { enabled: false }),
	};
	attachmentSync.enabled = enabled;
	return { ...source, attachmentSync };
}

/** 不可变更新：设置 skipDownload，保留已有子字段。 */
export function setAttachmentSkipDownload(
	source: FetchSourceSetting,
	skip: boolean
): FetchSourceSetting {
	const attachmentSync: AttachmentSyncConfig = {
		...(source.attachmentSync || { enabled: false }),
	};
	attachmentSync.skipDownload = skip;
	return { ...source, attachmentSync };
}
