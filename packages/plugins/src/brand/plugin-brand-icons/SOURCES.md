# Plugin directory brand assets

保留有校验记录的品牌 SVG 原始字节。它们在界面中仅作为图标装饰，应用名称由组件提供，不改 SVG 内的可访问性标记。

Kite displays these marks to identify third-party services, not to represent endorsement or partnership. Brand rights remain with their owners. Use a neutral text tile when no suitable product mark is available; do not substitute a parent logo for a different product.

- Monochrome SVGs: [Simple Icons, pinned revision](https://github.com/simple-icons/simple-icons/tree/e435c5fbddb13e490f4746281cda378a3c9e7001/icons). [CC0 project license](https://github.com/simple-icons/simple-icons/blob/e435c5fbddb13e490f4746281cda378a3c9e7001/LICENSE.md) and [brand disclaimer](https://github.com/simple-icons/simple-icons/blob/e435c5fbddb13e490f4746281cda378a3c9e7001/DISCLAIMER.md). The Alibaba Cloud mark identifies Alibaba Cloud OpenAPI itself. The legacy `google.svg` is not mapped to Google product entries.
- `monday.png`: [monday.com official logo kit](https://monday.com/newsroom/press-kit/logos), [original site icon](https://dapulse-res.cloudinary.com/image/upload/mobile_menu/Monday.png).
- `volcengine.svg`: original `volcengine-color.svg` from [Lobe Icons](https://github.com/lobehub/lobe-icons), `@lobehub/icons-static-svg@1.107.0` (already pinned in the desktop client).
- Slack and WPS use the existing installed [Hugeicons Free](https://github.com/hugeicons/hugeicons-react) icons. WPS uses the suite's mark, not a fabricated edition-specific mark.

These files are bundled. No provider page or favicon service is contacted when rendering a card or detail.

## Google product icons (checked 2026-12-15)

Product identities are distinct: Google Drive, Gmail, Google Calendar, Google Docs and Google Sheets do not use the generic Google G. The original files are bundled without modification, recoloring or masking; CSS only scales them proportionally. They identify integrations next to their product names, not Kite's own brand or an endorsement.

Permission basis: [Google's product co-branding guidance](https://partnermarketinghub.withgoogle.com/brands/google/use-cases/product-co-branding/) allows necessary product icons in compatible-product grids or action-related product UI, with context and no implied Google authorship. [Google Drive's specific guide](https://developers.google.com/workspace/drive/api/guides/branding) says logo use needs no pre-approval, requires original artwork and permits resizing only. These are purpose-limited brand guidelines, not a transfer of trademark rights or a blanket open-source license. Google Drive, Gmail, Google Calendar, Google Docs and Google Sheets are trademarks of Google LLC.

The [Workspace Help artwork page](https://knowledge.workspace.google.com/admin/getting-started/brand-your-internal-communications-with-google-workspace) supplies the SVG artwork. Its internal-communications wording is not itself relied upon as permission for Kite; the product co-branding guidance above supplies the integration-display basis.

| Local file | Official original | SHA-256 |
| --- | --- | --- |
| `google-drive.png` | https://www.gstatic.com/images/branding/productlogos/drive_2026/v2/web-64dp/logo_drive_2026_color_2x_web_64dp.png | `39e2c15449e7fa75ebe3a29f3f99e2e9ee11b5ef36aebf4dda3d30e484635495` |
| `google-calendar.svg` | https://knowledge.workspace.google.com/static/images/icons/product/calendar.svg | `7f55cd877b2261948168db3d2e9468c0cf3f07766789489e853a0f9931dff8ea` |
| `google-gmail.svg` | https://knowledge.workspace.google.com/static/images/icons/product/gmail.svg | `0a242131424b796a26247a8edd41d66fa294da6d177897526a19b7e81aedfdb8` |
| `google-docs.svg` | https://knowledge.workspace.google.com/static/images/icons/product/docs.svg | `5e9bbbba853ebe62ddce006e41465f9d44e7a6a7cb083a770d1667bdd6e87140` |
| `google-sheets.svg` | https://knowledge.workspace.google.com/static/images/icons/product/sheets.svg | `3538632f4b58f1b5f5bd9490b69f6eda036d8a4c544b1b336121c07fd6d040cf` |

Existing third-party icon-library assets above are retained, not newly verified vendor downloads. For further services, do not equate a favicon, publicly downloadable image or icon-library license with permission to use a provider's trademark. Keep the neutral text fallback until an appropriate official use basis is recorded.

## Other vendor originals (checked 2026-12-15)

- `github.svg`: unchanged `GitHub Logos/SVG/GitHub_Invertocat_White.svg` from [GitHub's official ZIP](https://brand.github.com/GitHub_Logos.zip). [Logo usage](https://brand.github.com/foundations/logo) explicitly lists showing a project's GitHub integration as a permitted context; retain secondary placement, product-name context, clear space, original artwork and no implied endorsement. White original displayed on Kite's existing dark GitHub tile, not recolored by CSS.
- `linear.svg`: unchanged `logo-light.svg` from [Linear's official asset bundle v3](https://static.linear.app/design-assets/Linear-Brand-Assets.zip?v=3). [Linear's brand guidelines](https://linear.app/brand) permit the logomark for tight layouts and logo grids; do not alter files, imply endorsement or combine the mark into Kite's own brand. White original displayed on the existing Linear tile without CSS recoloring.

These two replace earlier Simple Icons copies, not additional application connections. They remain proprietary marks subject to the linked guidelines. Sentry's current official logo builder was reviewed, but its reporters/partners wording alone was not treated as a general integration-display grant; the existing Sentry asset was left unchanged. Slack and other remaining legacy sources have not been re-verified in this pass.

- `github.svg` SHA-256: `ccd84c89b1056345608fc3489357f8acc7397e49a3cdc2d418b6c8016911d47b`.
- `linear.svg` SHA-256: `32f9883452188b39787f8242c7bfce723ded255f35f13254e727871d3dae2fd1`.

## Additional integration identifiers (checked 2026-12-15)

- Firecrawl: [official press/brand guidance](https://www.firecrawl.dev/press-brand) supplies the flame symbol for square/minimal placements; preserve original artwork.
- Tavily: [official brand guidelines](https://www.tavily.com/brand) expressly allow necessary referential identification of its services without endorsement or disproportionate prominence. Use the supplied black mark on off-white and reserve clear space at least equal to its height. Kite uses 30% of its identity tile for the mark. This does not authorize co-branded marketing.
- Context7: [official server manifest](https://github.com/upstash/context7/blob/master/server.json) advertises this exact icon for MCP client display. Its repository has the MIT license, copied as `CONTEXT7-LICENSE.txt`; the icon identifies Context7 only, not Kite.
- Hugging Face: [official brand page](https://huggingface.co/brand) provides the original logo for use in projects. Keep official artwork and provider-name context.
- Stripe: [official marks terms](https://stripe.com/legal/marks) permit truthful service references in the portion of an application directly related to Stripe, without endorsement. The original parallelogram from that page is used only in the Stripe integration tile; this is not a payment-processing certification or partnership.
- Exa: [official brand guide](https://exa.ai/brand) permits full logo or standalone symbol with original proportions/clear space. `exa.svg` is unchanged `exa-logo/logomark/svg/exa-logomark-blue.svg` from the official ZIP. No partnership template or co-branding is used.

All six original assets bypass the monochrome mask. Attribution: Firecrawl, Tavily, Context7, Hugging Face, Stripe and Exa names and marks belong to their respective owners. No open-source trademark grant is implied by bundling.

| File | Official source | SHA-256 |
| --- | --- | --- |
| `firecrawl.png` | https://www.firecrawl.dev/brand/firecrawl-light-logo.png | `507efc22fae6dfe75505ac9d1ed9c028f2db18f75d49cee969b5d536ec9817e5` |
| `tavily.svg` | https://www.tavily.com/logos/tavily-mark-black.svg | `320ef37b5a13331bee4d756c6aed45422e61e73a02816ac3a4768815f6ed5153` |
| `context7.png` | https://raw.githubusercontent.com/upstash/context7/master/public/icon.png | `1165942109f480ebab72741a84da4dba83e2d2a9872682bc1683d3bb12d51cc1` |
| `hugging-face.svg` | https://huggingface.co/datasets/huggingface/brand-assets/resolve/main/hf-logo.svg?download=true | `942cad1ccda905ac5a659dfd2d78b344fccfb84a8a3ac3721e08f488205638a0` |
| `stripe.svg` | https://images.stripeassets.com/fzn2n1nzq965/2phuvRabuaCNWJGPHi7EFY/c74b44260751b74905cf417e5886d757/parallelogram.svg?q=80&w=1082 | `7253e3eb4657773723a696a1f4ad9c8f62794191b9f09c1359db74a51d2d3ae5` |
| `exa.svg` | https://exa.imgix.net/site/brand/exa-logos.zip | `df218d571607bf11e87cec3f886a48984f85a1ab455f9ccafa4b7d884100fba4` |

The `bailian-search` service uses the existing Alibaba Cloud identity to identify its provider, not an invented Bailian-specific logo. See the current catalogue tables below for which domestic identities use publisher assets. Render's previously cited brand page returned HTTP 404 during this pass, so its existing legacy mark is not reclassified as a newly verified official asset.

MiniMax's [official brand terms](https://www.minimax.cn/brand-vi) require approval for scenarios not specifically addressed and state that the guidelines are not a commercial license; the Coding Plan directory entry retains its text identity pending applicable use permission. The Datadog guide uses the original icon-only RGB PNG from the vendor ZIP listed below. No permission requests were sent on the user's behalf.

### Office and creator integrations

- `gitbook.png`: unmodified dark logo PNG linked as [GitBook-icon-dark.png](https://1172530391-files.gitbook.io/~/files/v0/b/gitbook-x-prod.appspot.com/o/spaces%2FsdSkN433H8T8xAiH8slE%2Fuploads%2FsoL9AtkSStkTyZJNOAHG%2FGitBook-icon-dark.png?alt=media&token=d6da3dc5-6c2e-401f-923d-0ca3a02968a2) in [GitBook's brand assets](https://gitbook.gitbook.io/brand-Assets). The guide covers websites/apps and PNG use in third-party apps. Use this original on a matching light tile, preserve aspect ratio and color, and use only to identify the GitBook integration, not to imply endorsement. SHA-256: `5781832f1d1f60b9c3b401425a7982e2ced078b0c26e98dd584592b66040d6ee`.
- Buffer and Canva currently use publisher images (listed below). [Buffer's developer guidelines](https://developers.buffer.com/guides/building-apps.html) call for written approval for its logo, and [Canva's developer terms §6](https://www.canva.com/policies/canva-developer-terms/) require explicit authorization.
- Gamma uses the contained avatar from its [official brand book](https://brand.gamma.app/), which identifies that asset for integrations.

## Catalogue coverage

Every built-in catalogue integration and guide has a local brand or provider image. Unknown and custom identities never inherit marks by display name or suffix.

PandaDoc's [official MCP manifest v1.0.6](https://github.com/PandaDoc/mcp-server-guide/blob/5078c358c7f37fb53aa821e522544c028f7655d0/server.json) expressly supplies light and dark assets for MCP clients. Only identify the corresponding PandaDoc connection; do not imply endorsement or repurpose the mark. The upstream [MIT notice](https://github.com/PandaDoc/mcp-server-guide/blob/5078c358c7f37fb53aa821e522544c028f7655d0/LICENSE) is preserved as `pandadoc-LICENSE.txt` and copied into the desktop build’s `plugin-brand-licenses/`.

| Local file | Pinned original | SHA-256 |
| --- | --- | --- |
| `pandadoc-light.png` | [pd-logo_black.png](https://raw.githubusercontent.com/PandaDoc/mcp-server-guide/5078c358c7f37fb53aa821e522544c028f7655d0/assets/pd-logo_black.png) | `6cbbd87b73ee6f911196bf2c1494bf8564b0ecfdfe353ad6cc355e057447bac1` |
| `pandadoc-dark.png` | [pd-logo_green.png](https://raw.githubusercontent.com/PandaDoc/mcp-server-guide/5078c358c7f37fb53aa821e522544c028f7655d0/assets/pd-logo_green.png) | `c90b270419c272d3d275f90a03c87b98218dd9dc8cceb45633a9ad78125f9f52` |

## Publisher artwork selected for the catalogue

Original bytes from product sites, the official MCP registry/marketplace, or publisher App Store listings. Source verification is not a claim of vendor approval or partnership. Use the marks only beside their corresponding integration. BigModel identifies the provider of 智谱联网搜索; ZRead has its own mark. MaxCompute (listed as ODPS, ID 13533403) and the retired Yunxiao entry (RDC, ID 13533384) use the original orange product vectors published by 阿里云设计中心.

| Catalogue entry | Source | SHA-256 |
| --- | --- | --- |
| `kite-apps:tencent-docs` | [tencent-docs.png](https://developer.qcloudimg.com/operation/attachment/900005/20260310-5b0356a0.png) | `f9fa578103ecd3763709a5015363479252cdf145b610ec57c57f1c56f559095a` |
| `kite-apps:buffer` | [buffer.png](https://buffer.com/img/logos/buffer-logo.png) | `5193a2a650f0bb32b7496d989a861775cccd9c9e273116b29e240c672dfeea16` |
| `kite-apps:feishu` | [feishu.png](https://p1-hera.feishucdn.com/tos-cn-i-jbbdkfciu3/84a9f036fe2b44f99b899fff4beeb963~tplv-jbbdkfciu3-image:100:100.image) | `a8b56475a902623937409d0fdc68b4b91040aa6ce34cd71e7870acf0cc8a62d9` |
| `kite-apps:zhipu-search` | [zhipu-search.png](https://docs.bigmodel.cn/mintlify-assets/_mintlify/favicons/zhipu-ef7018ed/uX_6lYCPLvdOcSdM/_generated/favicon/android-chrome-192x192.png) | `13b6c7b8072cfbbbaf6d736595a681eb69a180135ee6cdbf37b23e2d4b32eebe` |
| `kite-apps:zread` | [zread.png](https://zread.ai/apple-icon.png?fba691286aad3b59) | `9012eba770ffe93279bea7c0d45112be71565021a45e0cff71ca938461574bff` |
| `guide:wecom` | [wecom.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/18/ae/3d/18ae3dd3-5808-fa4a-ccdf-1fac368b00f6/AppIcon-0-0-1x_U007epad-0-1-0-sRGB-85-220.png/512x512bb.jpg) | `b5cbb01c30e5f1abe72c76a90de39a3c05ddce75a3f58725d160770c95f5b2be` |
| `guide:dingtalk` | [dingtalk.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/2e/e8/21/2ee821d6-960c-9ac6-cb49-0e094974153a/AppIcon-0-0-1x_U007epad-0-1-0-sRGB-85-220.png/512x512bb.jpg) | `207fea97eb69a5f92db0556eecd3967e3e00e824f047ed70c274258c77061344` |
| `guide:yuque` | [yuque.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/ad/37/98/ad3798bf-ca68-42af-fe7d-0aa5ddc58d72/AppIcon-0-0-1x_U007emarketing-0-8-0-0-85-220.png/512x512bb.jpg) | `74f8c360403428c6d862d3a38a3b540f56a00faeffebb16fa1dbb22282013aa7` |
| `guide:amap` | [amap.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/30/39/31/3039318e-fee6-e267-7ebf-3d5e87beb129/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg) | `cc189590f7e2cb0334939e825cded282178116df618862a62b006a142c6898da` |
| `guide:baidu-maps` | [baidu-maps.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/af/f0/b6/aff0b632-f373-59ab-6e6c-3fc361cf8386/appIconLiquid-0-0-1x_U007epad-0-1-0-0-sRGB-85-220.png/512x512bb.jpg) | `94d6fbdf114bb4a6779475cda6ea4db5728fe156ae57ed33856c47ae16bbc3b7` |
| `guide:canva` | [canva.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/d4/81/4c/d4814cf8-984c-7dd8-3c5e-0a0415a5c6bf/AppIcon-0-0-1x_U007epad-0-11-0-85-220.png/512x512bb.jpg) | `1b00bd02e7485482abd012c916a3753572b3e733e8cdd31070cbe73a999a38df` |
| `kite-apps:cloudbase-cn` | [cloudbase-cn.png](https://www.cloudbase.net/img/favicon.png) | `873d688c49b620a432147c45e94ce9bee919ba8893c2e757ccf1034f88f4e46b` |
| `kite-apps:guance-hangzhou` | [guance-hangzhou.ico](https://www.guance.com/favicon-20261028.ico) | `d0787f9065600f81b5b06bb9235a20e96c2b55b20be07f389cc1b9409b88d8e2` |
| `guide:datadog` | [datadog.png](https://corp.dd-static.net/zip/Logo_Assets.zip) | `6dd728fdc54087c30fda3ade2fb55a25c2ef0194243fd7364084c0a198ea93e1` |
| `guide:gamma` | [gamma.png](https://drive.google.com/file/d/1KvWX1dHmHaHdiK26e9GRgVbhSBwPbCxD/view) | `bcee9949dc08526b6a571bf0f4662bf0068c2b77bf48ed6cfea9a67d0f59d515` |
| `kite-apps:maxcompute-cn` | [maxcompute-cn.svg](https://www.iconfont.cn/collections/detail?cid=21408) | `cf2f1746cfb85d134f9ef9ddaf1eff096c3ca0d98acb7c4995aac57dc418e07d` |
| `kite-apps:yunxiao` | [yunxiao.svg](https://www.iconfont.cn/collections/detail?cid=21408) | `68cac739608bf5aa8569eb62d0dacc6be7d3132061253040bba8e41be3dde25b` |
| `kite-apps:pixso` | [pixso.ico](https://cms.pixso.cn/images/favicon.ico) | `94712c33544afd45a750413befc1fda90c388203ab925037f854378cea6848ec` |
| `kite-apps:modao` | [modao.ico](https://images.modao.cc/images/favicon.ico) | `87e5bc10f85200fb2229b7ebd4dc5ac4ca03583b1cd955c4fd4bea617548245e` |
| `kite-apps:gaoding` | [gaoding.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/a5/1a/bd/a51abddb-6d41-84fd-a8fd-fb34438fa78b/AppIcon-0-0-1x_U007epad-0-11-0-85-220.png/512x512bb.jpg) | `133ff5238030e17541346a08ec2907c991bfc9e51c83d68c424d0f7a078f6ebf` |
| `kite-apps:zhihu` | [zhihu.jpg](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/02/7f/62/027f6233-5aa2-5cfa-38ca-8a7b7ad892d5/AppIcon-0-0-1x_U007emarketing-0-7-0-sRGB-85-220.png/512x512bb.jpg) | `aedf30b75fce2b08b6a7e4ce8c106f459f203c29c9c1caa64f96ced43a961227` |

- [Obsidian](https://obsidian.md/images/obsidian-logo-gradient.svg) — `obsidian.svg`
- [`joplin.png`](https://joplinapp.org/images/Icon512.png)
- [`zotero.ico`](https://www.zotero.org/favicon.ico)
- [`memos.png`](https://usememos.com/brand/favicon-192.png)
- [`siyuan.png`](https://b3log.org/images/brand/siyuan-128.png)
- [Microsoft Learn](https://learn.microsoft.com/favicon.ico) — `microsoft-learn.ico`
