# S3 Linked Uploader

一个 Obsidian 插件：批量上传指定笔记目录中**实际引用的本地附件**，并将笔记链接替换为 S3 URL。

它通过已安装的 [S3 Image Uploader](https://github.com/jvsteiner/s3-image-uploader) 上传，因此可使用该插件已配置的 AWS S3、Cloudflare R2、MinIO 或其他 S3 兼容存储。

## 功能

- 仅处理指定笔记目录及其子目录。
- 从 Markdown 链接和 Obsidian 嵌入链接中解析实际引用的本地附件。
- 上传笔记实际引用的本地附件，并将笔记中的链接替换为存储 URL。
- 保留本地原附件，不移动、不删除。
- 记录已上传文件的修改时间与大小，重复执行时不重复上传未改动的文件。

## 前置条件

1. Obsidian 1.5.0 或更高版本。
2. 已安装、启用并配置 **S3 Image Uploader**。

本插件复用 S3 Image Uploader 的上传方法和现有存储配置；不会新增、复制或显示 Access Key、Secret Key 等密钥。

## 安装

1. 下载发布版中的 `main.js` 和 `manifest.json`。
2. 在 Obsidian 库中创建 `.obsidian/plugins/s3-linked-uploader/`。
3. 将两个文件复制到该目录。
4. 重载 Obsidian，并在“第三方插件”中启用 **S3 Linked Uploader**。

## 使用

1. 打开“设置 → S3 Linked Uploader”。
2. 在“笔记目录”填写需要处理的目录；多个目录使用英文逗号分隔。
3. 从命令面板运行“上传指定笔记关联附件”。

插件上传这些笔记实际引用的所有本地附件；不会上传或改写指向其他 Markdown 笔记的链接。已知格式会附带正确的 MIME 类型，其他格式作为通用二进制文件上传。

### 笔记目录格式

填写的是 **Markdown 笔记所在目录**，不是附件目录；路径相对于 Obsidian 库根目录。

单个目录示例：

```text
00.收集箱Inbox/01.小红书Rednote
```

多个目录使用英文逗号分隔：

```text
00.收集箱Inbox/01.小红书Rednote, 00.收集箱Inbox/02.网页Clippings
```

- 不要以 `/` 开头，不要写 `**`，也不要填写具体文件名。
- 不要填写 `附件/XHS` 这类附件目录。
- 插件会处理该笔记目录及其所有子目录中，实际引用本地附件的 Markdown 笔记。

## 限制

- 远程 URL 不会被下载或上传，只有本地附件会处理。
- 插件依赖 S3 Image Uploader 当前的内部上传方法；后者进行重大 API 变更时，可能需要适配。

## License

[MIT](LICENSE)
