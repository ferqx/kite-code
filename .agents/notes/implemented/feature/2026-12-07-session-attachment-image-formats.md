# Agent Note: 会话附件图片格式的本地解码

Status: implemented

## Problem

会话附件需要查看 BMP、SVG、HEIC 和多页 TIFF。文件可来自其他会话参与者，预览必须沿用已核实的原件读取资格，不能让文件内容取得访问本机路径或网络的能力。图库照片与多页图档还需要按实际主图和页码显示。

## Decision

在现有隔离图片解码进程中读取 BMP、SVG、HEIC 和 TIFF。BMP 校验头和像素范围后转换，SVG 以无基址的缓冲区栅格化，HEIC 用随包且经摘要核对的 libheif WASM 取主图，TIFF 仅按请求页解码。SVG 预览只使用生成的图像，解码失败在面板内提示。 [桌面实现](../../../../apps/desktop/docs/input-and-startup.md#markdown-与附件输入)

## Alternatives considered

- 让预览视图直接载入 SVG 原件可省去转换，但会把原文件交给浏览器的文档解析路径，也难以保持静态显示。无基址的栅格化复用现有显示副本及隔离子进程。 [librsvg 资源解析规则](https://gnome.pages.gitlab.gnome.org/librsvg/Rsvg-2.0/class.Handle.html)
- 使用系统扩展或外部服务读取 HEIC 会使相同附件的结果依赖终端环境或网络，随包的解码器可复现在本机离线运行。
- 一次生成多页 TIFF 的全部页图会使首屏等待和峰值成本随文件页数增加。每次只读取所选页并保留最近两页的显示副本。

## Consequences

图片原件仍由原会话和文件操作权限保护。新增的产物包含固定版本的 HEIC 解码器及许可证声明，发布仍按原制品与平台门禁进行。 [Native 构建边界](../../../../apps/desktop/docs/native-release.md)
