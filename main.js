const { Notice, Plugin, PluginSettingTab, Setting, normalizePath } = require("obsidian");

const DEFAULT_SETTINGS = {
  noteFolders: "",
  uploads: {},
};

const MEDIA_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif",
  "mp4", "mov", "m4v", "mp3", "m4a", "wav", "ogg",
]);

const MIME_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
};

module.exports = class S3LinkedUploader extends Plugin {
  async onload() {
    await this.loadSettings();
    this.addSettingTab(new S3LinkedUploaderSettings(this.app, this));
    this.addCommand({
      id: "upload-selected-attachments",
      name: "上传指定笔记关联附件",
      callback: () => this.uploadAttachments(),
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.uploads = this.settings.uploads || {};
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  getFolders(value) {
    return value
      .split(",")
      .map((folder) => normalizePath(folder.trim()))
      .filter(Boolean);
  }

  getUploader() {
    const uploader = this.app.plugins.getPlugin("s3-image-uploader");
    if (!uploader || typeof uploader.uploadFile !== "function") {
      throw new Error("请先启用并配置 S3 Image Uploader。");
    }
    if (!uploader.settings?.bucket || !uploader.settings?.imageUrlPath) {
      throw new Error("请先完成 S3 Image Uploader 的存储配置。");
    }
    return uploader;
  }

  collectAttachments(noteFolders) {
    const attachments = new Map();
    const notes = this.app.vault.getMarkdownFiles().filter((note) =>
      noteFolders.some((folder) => note.path.startsWith(`${folder}/`)),
    );

    for (const note of notes) {
      const cache = this.app.metadataCache.getFileCache(note);
      const references = [...(cache?.links || []), ...(cache?.embeds || [])];
      for (const reference of references) {
        if (!reference.link || !reference.original) continue;
        const file = this.app.metadataCache.getFirstLinkpathDest(reference.link, note.path);
        if (!file || !MEDIA_EXTENSIONS.has(file.extension.toLowerCase())) continue;

        const attachment = attachments.get(file.path) || { file, references: [] };
        if (!attachment.references.some((item) => item.note.path === note.path && item.original === reference.original)) {
          attachment.references.push({ note, original: reference.original, link: reference.link });
        }
        attachments.set(file.path, attachment);
      }
    }
    return attachments;
  }

  expandFolder(template, file) {
    const now = new Date();
    return (template || "")
      .replaceAll("${year}", String(now.getFullYear()))
      .replaceAll("${month}", String(now.getMonth() + 1).padStart(2, "0"))
      .replaceAll("${day}", String(now.getDate()).padStart(2, "0"))
      .replaceAll("${basename}", file.basename.replaceAll(" ", "-"))
      .replace(/^\/+|\/+$/g, "");
  }

  async hash(buffer) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async uploadFile(file, uploader) {
    const priorUpload = this.settings.uploads[file.path];
    if (priorUpload?.mtime === file.stat.mtime && priorUpload?.size === file.stat.size) {
      return { url: priorUpload.url, uploaded: false };
    }

    const buffer = await this.app.vault.readBinary(file);
    const hash = await this.hash(buffer);
    const folder = this.expandFolder(uploader.settings.folder, file);
    const key = folder ? `${folder}/${hash}.${file.extension}` : `${hash}.${file.extension}`;
    const media = new File([buffer], file.name, {
      type: MIME_TYPES[file.extension.toLowerCase()] || "application/octet-stream",
    });

    // ponytail: reuse the configured uploader; add a native S3 client only if its API changes.
    const url = await uploader.uploadFile(media, key);
    this.settings.uploads[file.path] = {
      url,
      mtime: file.stat.mtime,
      size: file.stat.size,
    };
    await this.saveSettings();
    return { url, uploaded: true };
  }

  remoteLink(reference, file, url) {
    if (reference.original.startsWith("![[") || reference.original.startsWith("[[")) {
      return ["jpg", "jpeg", "png", "gif", "webp", "avif"].includes(file.extension.toLowerCase())
        ? `![${file.basename}](${url})`
        : `[${file.name}](${url})`;
    }
    return reference.original.replace(reference.link, url);
  }

  async replaceLinks(attachments) {
    const replacementsByNote = new Map();
    for (const attachment of attachments.values()) {
      if (!attachment.url) continue;
      for (const reference of attachment.references) {
        const replacements = replacementsByNote.get(reference.note.path) || [];
        replacements.push({ reference, file: attachment.file, url: attachment.url });
        replacementsByNote.set(reference.note.path, replacements);
      }
    }

    let changed = 0;
    for (const replacements of replacementsByNote.values()) {
      const note = replacements[0].reference.note;
      await this.app.vault.process(note, (content) => {
        let updated = content;
        for (const replacement of replacements) {
          updated = updated.split(replacement.reference.original).join(
            this.remoteLink(replacement.reference, replacement.file, replacement.url),
          );
        }
        if (updated !== content) changed += 1;
        return updated;
      });
    }
    return changed;
  }

  async uploadAttachments() {
    try {
      const noteFolders = this.getFolders(this.settings.noteFolders);
      if (noteFolders.length === 0) {
        throw new Error("请先在插件设置中填写笔记目录。");
      }

      const attachments = this.collectAttachments(noteFolders);
      if (attachments.size === 0) {
        new Notice("指定笔记目录中没有引用可上传的本地图片、视频或音频文件。");
        return;
      }

      const uploader = this.getUploader();
      let uploaded = 0;
      let reused = 0;
      let notesUpdated = 0;
      const failures = [];

      new Notice(`开始处理 ${attachments.size} 个被笔记引用的本地附件…`);
      for (const attachment of attachments.values()) {
        try {
          const result = await this.uploadFile(attachment.file, uploader);
          attachment.url = result.url;
          if (result.uploaded) uploaded += 1;
          else reused += 1;
        } catch (error) {
          console.error("S3 linked attachment upload failed", attachment.file.path, error);
          failures.push(attachment.file.name);
        }
      }
      notesUpdated = await this.replaceLinks(attachments);

      const summary = `上传完成：新上传 ${uploaded}，复用 ${reused}，更新笔记 ${notesUpdated}`;
      new Notice(failures.length ? `${summary}；失败 ${failures.length} 个。` : summary);
    } catch (error) {
      console.error("S3 linked upload failed", error);
      new Notice(`关联附件上传失败：${error.message}`);
    }
  }
};

class S3LinkedUploaderSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "S3 关联上传器" });
    containerEl.createEl("p", {
      text: "填写要处理的笔记目录，可用逗号分隔多个目录。插件只上传这些笔记实际引用的本地附件，并把链接替换为 S3 链接；本地文件会保留。",
    });

    new Setting(containerEl)
      .setName("笔记目录")
      .setDesc("相对库根目录；多个目录用英文逗号分隔。仅处理这些目录及其子目录的 Markdown 笔记。")
      .addText((text) => text
        .setPlaceholder("例如：00.收集箱Inbox/01.小红书Rednote, 00.收集箱Inbox/02.网页Clippings")
        .setValue(this.plugin.settings.noteFolders)
        .onChange(async (value) => {
          this.plugin.settings.noteFolders = value.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("立即上传")
      .setDesc("上传指定笔记目录中引用的本地媒体，并回写链接。")
      .addButton((button) => button
        .setButtonText("上传指定笔记关联附件")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            await this.plugin.uploadAttachments();
          } finally {
            button.setDisabled(false);
          }
        }));
  }
}
