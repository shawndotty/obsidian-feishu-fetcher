/**
 * 取数字段列名：九列全部逐源可配，并给出 IOTO 英文/简中/繁中三套预设。
 *
 * 与 Airtable 蓝本的关键分歧：那里把 AttachmentChunks/Size/Hash 固定英文，
 * 但 IOTO 三语里这四列同样本地化（IOTOMultiLangs.js:244-270 / 533-559 / 820-846），
 * 照搬会导致简中/繁中表的附件一条都读不到。
 *
 * 缺省值与「IOTO-英文」预设只有一处不同：updatedTime 缺省为 `UpdatedIn`
 * （当前插件的服务端日期过滤列名），保证未开附件的现有源零回归；
 * 用户显式选了预设才切换到脚本口径的 `UpdatedTime`。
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

/** IOTO 三语预设：九列全配，与 IOTOMultiLangs 的 Sync* 取值一致。 */
export const FIELD_PRESETS: Record<string, ResolvedFieldNames> = {
	"IOTO-英文": {
		title: "Title",
		md: "MD",
		subFolder: "SubFolder",
		extension: "Extension",
		updatedTime: "UpdatedTime",
		attachment: "Attachment",
		chunks: "AttachmentChunks",
		size: "AttachmentSize",
		hash: "AttachmentHash",
	},
	"IOTO-简中": {
		title: "标题",
		md: "MD",
		subFolder: "子文件夹",
		extension: "扩展名",
		updatedTime: "更新时间",
		attachment: "附件",
		chunks: "附件分片数",
		size: "附件大小",
		hash: "附件哈希",
	},
	"IOTO-繁中": {
		title: "標題",
		md: "MD",
		subFolder: "子文件夾",
		extension: "擴展名",
		updatedTime: "更新時間",
		attachment: "附件",
		chunks: "附件分片數",
		size: "附件大小",
		hash: "附件雜湊",
	},
};

export const FIELD_PRESET_NAMES = Object.keys(FIELD_PRESETS);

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

/** 不可变更新：整组套用三语预设（写入顶层 fieldNames，单列手改仍可覆盖）。 */
export function setFieldPreset(
	source: FetchSourceSetting,
	presetName: string
): FetchSourceSetting {
	const preset = FIELD_PRESETS[presetName];
	if (!preset) return source;
	return { ...source, fieldNames: { ...preset } };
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
