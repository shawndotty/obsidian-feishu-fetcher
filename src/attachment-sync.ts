/**
 * 附件下载/还原通道：纯算法平移自 Airtable 蓝本（同源 IOTO 脚本），
 * 取字节链路按飞书协议重写（file_token + drive download + bitablePerm extra）。
 *
 * 纪律：全链路只用原生 fetch（arrayBuffer 是方法），绝不写半成品；
 * 分片按 index 显式排序、缺片不拼、size/hash 不符不写。
 */
import { Notice } from "obsidian";
import { t } from "./lang/helpers";
import type {
	FeishuAttachment,
	RecordFields,
	ResolvedAttachmentConfig,
} from "./types";

const PART_SUFFIX_PATTERN = /\.part(\d{2,})-(\d{2,})\.([A-Za-z0-9]+)$/i;
const DRIVE_DOWNLOAD_ROOT =
	"https://open.feishu.cn/open-apis/drive/v1/medias/";

/** 只取插件 Vault 中本通道会用到的能力，避免重定义整个 Obsidian Vault。 */
export interface AttachmentVault {
	adapter?: {
		writeBinary?: (path: string, data: ArrayBuffer) => Promise<void>;
		write?: (path: string, data: unknown) => Promise<void>;
		exists?: (path: string) => Promise<boolean>;
	};
	getAbstractFileByPath?: (path: string) => unknown;
	getFileByPath?: (path: string) => unknown;
	create: (path: string, content: string) => Promise<unknown>;
	modifyBinary: (file: unknown, data: ArrayBuffer) => Promise<void>;
}

export interface PartFileNameInfo {
	base: string;
	ext: string;
	index: number;
	total: number;
	name: string;
}

/** 拆「主名 + 扩展名」，只按最后一个点切（分片名内部也有点）。 */
export function splitBaseAndExt(fileName: string): [string, string] {
	const name = String(fileName ?? "");
	const dot = name.lastIndexOf(".");
	return dot > 0
		? [name.slice(0, dot), name.slice(dot + 1)]
		: [name, ""];
}

/** 反推分片名 → { base, ext, index, total, name }；不是分片名返回 null。 */
export function parsePartFileName(fileName: string): PartFileNameInfo | null {
	const matched = PART_SUFFIX_PATTERN.exec(String(fileName ?? ""));
	if (!matched) return null;
	const index = Number(matched[1]);
	const total = Number(matched[2]);
	const ext = matched[3];
	if (!(index >= 1 && total >= 1 && index <= total)) return null;
	const base = String(fileName).slice(0, matched.index);
	return { base, ext, index, total, name: ext ? `${base}.${ext}` : base };
}

/** 两位补零（不依赖 ES2017 的 padStart，插件 tsconfig lib 只到 ES7）。 */
function pad2(value: number): string {
	const str = String(value);
	return str.length < 2 ? "0" + str : str;
}

/** 生成分片名：index/total 从 1 起，补齐两位便于字典序 = 数值序。 */
export function makePartFileName(
	fileName: string,
	index: number,
	total: number
): string {
	const [base, ext] = splitBaseAndExt(fileName);
	const nn = pad2(index);
	const mm = pad2(total);
	return ext ? `${base}.part${nn}-${mm}.${ext}` : `${base}.part${nn}-${mm}`;
}

/** 分片按序号拼接（各片可能来自不同 Uint8Array 视图）。 */
export function concatBytes(partsList: Uint8Array[]): Uint8Array {
	const parts = partsList.filter(Boolean);
	let total = 0;
	for (const part of parts) total += part.length;
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		merged.set(part, offset);
		offset += part.length;
	}
	return merged;
}

/** FNV-1a 32bit 短 hash（手写补零避免 padStart 依赖）。 */
export function shortHash(bytes: Uint8Array): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < bytes.length; i += 1) {
		hash ^= bytes[i];
		hash =
			(hash +
				((hash << 1) +
					(hash << 4) +
					(hash << 7) +
					(hash << 8) +
					(hash << 24))) >>>
			0;
	}
	let hex = hash.toString(16);
	while (hex.length < 8) hex = "0" + hex;
	return hex;
}

/** Uint8Array → 独立 ArrayBuffer（兼容 subarray 视图，不把整块底层 buffer 写出去）。 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return copy.buffer;
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object"
		? (value as Record<string, unknown>)
		: {};
}

/** 外部字段进文件系统前的边界校验：拒绝 ..、绝对路径、盘符。 */
export function sanitizeExternalPath(value: unknown): string {
	if (typeof value !== "string" || !value) return "";
	const segments = value.split(/[\\/]/);
	if (
		segments.some((segment) => segment === "..") ||
		value.startsWith("/") ||
		value.startsWith("\\") ||
		/^[A-Za-z]:/.test(value)
	) {
		new Notice(t("Unsafe path ignored: ") + value);
		return "";
	}
	return value;
}

/** SEARCH 是子串匹配，补前缀过滤防 Demo/Feishu-old 这类误命中。 */
export function isPathUnder(path: string, folder: string): boolean {
	const normalized = String(path ?? "");
	const root = String(folder ?? "").replace(/\/+$/, "");
	if (!root) return true;
	return normalized === root || normalized.startsWith(root + "/");
}

export interface AttachmentDownloadGroup {
	name: string;
	total: number;
	missing: number[];
	parts: Array<{ index: number; name: string; bytes: Uint8Array }>;
	meta: { chunks: number; size: number; hash: string };
}

export interface DownloadResult {
	ok: boolean;
	reason?: string;
	name?: string;
	missing?: number[];
	groups: AttachmentDownloadGroup[];
}

export interface RestoreOutcome {
	restored: number;
	raw: number;
	skipped: number;
	failed: number;
}

export interface AttachmentSyncerOptions {
	apiUrlRoot: string;
	getToken: () => string;
	/** 按整条记录算一次 extra；缺 field_id 时由 feishu-schema 决定降级或报错。 */
	buildExtra: (
		recordId: string,
		fieldName: string,
		fileTokens: string[],
		attachments: FeishuAttachment[]
	) => Promise<string | null>;
}

export class AttachmentSyncer {
	private vault: AttachmentVault;
	private options: AttachmentSyncerOptions;

	constructor(vault: AttachmentVault, options: AttachmentSyncerOptions) {
		this.vault = vault;
		this.options = options;
	}

	/**
	 * 取字节优先级：附件自带 url（带 Bearer）→ drive download + extra（带 Bearer）→ null。
	 * file_token 绝不当 url 用；失败返回 null 交给上层缺片告警，绝不写半成品。
	 */
	async fetchAttachmentBytes(
		attachment: FeishuAttachment,
		extra: string | null
	): Promise<Uint8Array | null> {
		const auth = {
			headers: { Authorization: `Bearer ${this.options.getToken()}` },
		};
		if (attachment && attachment.url) {
			try {
				const response = await fetch(attachment.url, {
					method: "GET",
					...auth,
				});
				if (response.ok) {
					return new Uint8Array(await response.arrayBuffer());
				}
			} catch (error) {
				console.error("feishu attachment url fetch failed:", error);
			}
		}
		const fileToken = attachment && attachment.file_token;
		if (!fileToken) return null;
		const suffix = extra ? `?extra=${extra}` : "";
		const url =
			DRIVE_DOWNLOAD_ROOT +
			`${encodeURIComponent(fileToken)}/download${suffix}`;
		try {
			const response = await fetch(url, { method: "GET", ...auth });
			if (response.ok) {
				return new Uint8Array(await response.arrayBuffer());
			}
		} catch (error) {
			console.error("feishu attachment download failed:", error);
		}
		return null;
	}

	/**
	 * 按附件 name 分组、按 index 排序、算 missing，逐片取字节。
	 * meta 的 chunks/size/hash 列名走 config.fieldNames（九列全本地化）。
	 */
	async downloadAttachmentForRecord(
		recordId: string,
		fields: RecordFields,
		config: ResolvedAttachmentConfig
	): Promise<DownloadResult> {
		const names = config.fieldNames;
		const rawAttachments = (fields as Record<string, unknown>)[names.attachment];
		if (!Array.isArray(rawAttachments) || !rawAttachments.length) {
			return { ok: false, reason: "no-attachment", groups: [] };
		}
		const attachments = rawAttachments.map(
			(item) => asRecord(item) as FeishuAttachment
		);

		const grouped = new Map<
			string,
			{
				name: string;
				total: number;
				entries: Array<{ index: number; attachment: FeishuAttachment }>;
			}
		>();
		for (const attachment of attachments) {
			const parsed = parsePartFileName(String(attachment.name || ""));
			const name = parsed ? parsed.name : String(attachment.name || "");
			const total = parsed ? parsed.total : 1;
			const index = parsed ? parsed.index : 1;
			if (!grouped.has(name)) {
				grouped.set(name, { name, total, entries: [] });
			}
			const group = grouped.get(name);
			if (group) group.entries.push({ index, attachment });
		}

		const needsExtra = attachments.some((item) => !item.url);
		const fileTokens = attachments
			.map((item) => item.file_token)
			.filter((token): token is string => Boolean(token));
		const extra = needsExtra
			? await this.options.buildExtra(
					recordId,
					names.attachment,
					fileTokens,
					attachments
			)
			: null;

		const groups: AttachmentDownloadGroup[] = [];
		for (const group of grouped.values()) {
			group.entries.sort((a, b) => a.index - b.index);
			const present = new Set<number>(
				group.entries.map((entry) => entry.index)
			);
			const missing: number[] = [];
			for (let i = 1; i <= group.total; i += 1) {
				if (!present.has(i)) missing.push(i);
			}

			const parts: AttachmentDownloadGroup["parts"] = [];
			for (const entry of group.entries) {
				const bytes = await this.fetchAttachmentBytes(
					entry.attachment,
					extra
				);
				if (!bytes) {
					return {
						ok: false,
						reason: "fetch-failed",
						name: group.name,
						missing,
						groups,
					};
				}
				parts.push({
					index: entry.index,
					name: entry.attachment.name || group.name,
					bytes,
				});
			}

			groups.push({
				name: group.name,
				total: group.total,
				missing,
				parts,
				meta: {
					chunks: Number((fields as Record<string, unknown>)[names.chunks]),
					size: Number((fields as Record<string, unknown>)[names.size]),
					hash: String(
						(fields as Record<string, unknown>)[names.hash] || ""
					),
				},
			});
		}
		return { ok: true, groups };
	}

	/**
	 * skipDownload 早退；缺片原样落盘 + 告警、不拼错文件；
	 * 拼接前再按 index 排序；size/hash 双校验（缺列跳过校验、不做假阳性拦截）；
	 * 不符不写；成功才落盘。
	 */
	async restoreAttachmentFromRecord(
		recordId: string,
		fields: RecordFields,
		validFileName: string,
		extension: string,
		folderPath: string,
		config: ResolvedAttachmentConfig
	): Promise<RestoreOutcome> {
		const outcome: RestoreOutcome = {
			restored: 0,
			raw: 0,
			skipped: 0,
			failed: 0,
		};
		if (config.skipDownload) {
			outcome.skipped += 1;
			new Notice(t("Attachment download skipped: ") + validFileName);
			return outcome;
		}

		const result = await this.downloadAttachmentForRecord(
			recordId,
			fields,
			config
		);
		if (!result.ok || !result.groups.length) {
			outcome.failed += 1;
			const prefix =
				result.reason === "no-attachment" || !result.groups.length
					? t("Attachment missing in field: ")
					: t("Attachment fetch failed: ");
			new Notice(
				prefix + validFileName + ` (${config.fieldNames.attachment})`
			);
			return outcome;
		}

		for (const group of result.groups) {
			const targetName =
				result.groups.length === 1
					? `${validFileName}.${extension}`
					: group.name || `${validFileName}.${extension}`;
			const targetPath = `${folderPath}/${targetName}`;

			if (group.missing && group.missing.length) {
				for (const part of group.parts) {
					await this.writeAttachmentFileIfChanged(
						`${folderPath}/${part.name}`,
						part.bytes
					);
					outcome.raw += 1;
				}
				new Notice(
					t("Attachment parts incomplete, missing: ") +
						validFileName +
						" [" +
						group.missing.join(",") +
						"]"
				);
				continue;
			}

			const orderedParts = [...group.parts].sort(
				(a, b) => (a.index || 0) - (b.index || 0)
			);
			const bytes = concatBytes(orderedParts.map((part) => part.bytes));

			if (
				Number.isFinite(group.meta.size) &&
				group.meta.size > 0 &&
				group.meta.size !== bytes.length
			) {
				outcome.failed += 1;
				new Notice(t("Attachment size or hash mismatch: ") + validFileName);
				continue;
			}
			if (group.meta.hash && group.meta.hash !== shortHash(bytes)) {
				outcome.failed += 1;
				new Notice(t("Attachment size or hash mismatch: ") + validFileName);
				continue;
			}

			await this.writeAttachmentFileIfChanged(targetPath, bytes);
			outcome.restored += 1;
			new Notice(
				t("Attachment restored: ") +
					validFileName +
					` (${group.parts.length})`
			);
		}
		return outcome;
	}

	/**
	 * 落盘附件字节：普通目录走 vault.create + vault.modifyBinary；
	 * 配置目录（.obsidian 开头）走 adapter.writeBinary，不当文本处理。
	 */
	async writeAttachmentFileIfChanged(
		path: string,
		bytes: Uint8Array
	): Promise<void> {
		const data = toArrayBuffer(bytes);
		if (path.startsWith(".")) {
			const adapter = this.vault.adapter;
			if (adapter && typeof adapter.writeBinary === "function") {
				await adapter.writeBinary(path, data);
			} else if (adapter && typeof adapter.write === "function") {
				await adapter.write(path, bytes);
			}
			return;
		}

		let existing =
			typeof this.vault.getAbstractFileByPath === "function"
				? this.vault.getAbstractFileByPath(path)
				: this.vault.getFileByPath
				? this.vault.getFileByPath(path)
				: null;
		if (existing) {
			await this.vault.modifyBinary(existing, data);
			return;
		}
		await this.vault.create(path, "");
		existing =
			(typeof this.vault.getAbstractFileByPath === "function"
				? this.vault.getAbstractFileByPath(path)
				: this.vault.getFileByPath
				? this.vault.getFileByPath(path)
				: null) || { path };
		await this.vault.modifyBinary(existing, data);
	}
}
