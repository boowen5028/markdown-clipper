// content.js - Markdown Clipper 内容提取脚本
// v1.0.8: 代码清理（删 425 行死代码 + 修复重复 cleanUrl + findMainContent 赋值 bug）
// 负责从页面中提取正文内容并转换为标准 Markdown

// ============================================================
// 一、消息监听
// ============================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'extract') {
    const result = extractContent(request.mode);
    sendResponse(result);
  }
  if (request.action === 'get_metadata') {
    sendResponse(extractMetadata());
  }
  return true;
});

// ============================================================
// 二、标签黑名单（跳过这些元素及其子元素）
// ============================================================

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'link', 'meta',
  'head', 'html',
  'iframe', 'embed', 'object',
  'svg', 'canvas', 'video', 'audio',
  'input', 'select', 'textarea', 'button',
  'template', 'slot',
]);

// 需要跳过的导航/侧边栏/脚部类名（用于智能提取模式）
const BLOCK_PATTERNS = [
  /nav/i, /sidebar/i, /footer/i, /comment/i,
  /advertisement/i, /ad-/i, /banner/i, /share/i,
  /menu/i, /toolbar/i, /widget/i, /related/i,
  /recommend/i, /hot/i, /rank/i, /subscribe/i,
  /copyright/i, /disclaimer/i,
];

// ============================================================
// 三、核心提取入口
// ============================================================

function extractContent(mode) {
  try {
    let markdown = '';
    const metadata = extractMetadata();

    switch (mode) {
      case 'smart':
        markdown = extractSmartArticle();
        break;
      case 'full':
        markdown = extractFullPage();
        break;
      case 'selection':
        markdown = extractSelection();
        break;
      default:
        markdown = extractSmartArticle();
    }

    return { success: true, markdown, metadata };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ============================================================
// 四、元数据提取
// ============================================================

function extractMetadata() {
  const meta = {};
  meta.title = document.title || '';
  // 清理 URL 追踪参数
  let rawUrl = window.location.href;
  try {
    const urlObj = new URL(rawUrl);
    // 删除常见追踪/来源参数
    const trackParams = ['from', 'scene', 'chksm', 'clicktime', 'color_scheme',
      'mid', 'idx', 'sn', '__biz', 'srcid', 'ver', 'pass_ticket', 'wxtoken'];
    trackParams.forEach(p => urlObj.searchParams.delete(p));
    // 去掉 hash 中的追踪片段
    if (urlObj.hash === '#rd' || urlObj.hash === '#wechat_redirect') {
      urlObj.hash = '';
    }
    rawUrl = urlObj.toString().replace(/#$/, '');
  } catch(e) {}
  meta.url = rawUrl;
  meta.domain = window.location.hostname;

  // 清理标题（去掉 " - 某某网站" 后缀）
  const separators = [' | ', ' - ', ' — ', ' – '];
  for (const sep of separators) {
    const idx = meta.title.lastIndexOf(sep);
    if (idx > 0) {
      const suffix = meta.title.substring(idx + sep.length).trim();
      if (suffix.length < 30 && !suffix.includes('。')) {
        meta.title = meta.title.substring(0, idx).trim();
        break;
      }
    }
  }

  // ===== 微信公众号专用元数据提取 =====
  if (window.location.hostname === 'mp.weixin.qq.com') {
    extractWechatMeta(meta);
  }

  // 通用作者提取（非微信页面或微信未提取到时）
  if (!meta.author) {
    const authorSelectors = [
      'meta[name="author"]',
      'meta[property="article:author"]',
      '[class*="author"][class*="name"]',
    ];
    for (const sel of authorSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        meta.author = (el.content || el.textContent || '').trim();
        if (meta.author) break;
      }
    }
  }

  // 描述
  const descSelectors = [
    'meta[name="description"]',
    'meta[property="og:description"]',
  ];
  for (const sel of descSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      meta.description = (el.content || el.textContent || '').trim();
      if (meta.description) break;
    }
  }

  return meta;
}

// ============================================================
// 四-B. 微信公众号专用元数据提取
// ============================================================

function extractWechatMeta(meta) {
  // 1. 公众号名称
  const nameEl = document.querySelector('#js_name') ||
                  document.querySelector('.profile_nickname');
  if (nameEl) {
    meta.account = nameEl.textContent.trim();
  }

  // 2. 作者（微信文章作者可能与公众号名不同）
  const authorEl = document.querySelector('#js_author_name');
  if (authorEl) {
    const text = authorEl.textContent.trim();
    if (text && text !== meta.account) {
      meta.author = text;
    } else if (!meta.author) {
      meta.author = text;
    }
  }
  // 如果没找到 #js_author_name，尝试从 .rich_media_meta 获取
  if (!meta.author) {
    const metaTextEls = document.querySelectorAll('.rich_media_meta_text');
    for (const el of metaTextEls) {
      const t = el.textContent.trim();
      if (t && t.length < 30 && !t.match(/\d{4}/)) { // 排除时间文本
        meta.author = t;
        break;
      }
    }
  }

  // 3. 发布时间（微信格式：2026年7月1日 18:58）
  const timeSelectors = [
    '.publish_time',
    '#publish_time',
    '.rich_media_meta_text[id*="time"]',
    '#js_publish_time',
  ];
  for (const sel of timeSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      const t = el.textContent.trim();
      if (t.match(/\d{4}/)) { // 包含年份
        meta.publishTime = t;
        break;
      }
    }
  }
  // 备选：从页面中搜索 "YYYY年M月D日 HH:MM" 格式
  if (!meta.publishTime) {
    const bodyText = document.body.innerText;
    const timeMatch = bodyText.match(/(\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2})/);
    if (timeMatch) {
      meta.publishTime = timeMatch[1];
    }
  }

  // 4. 原创标记
  // 微信原创文章在 #copyright_logo 区域显示 "原创" 或 "原创已声明"
  const copyrightEl = document.querySelector('#copyright_logo') ||
                      document.querySelector('.original_area') ||
                      document.querySelector('[class*="copyright_logo"]');
  if (copyrightEl) {
    const text = copyrightEl.textContent || '';
    meta.isOriginal = text.includes('原创');
  }
  // 备选：搜索页面中的 "原创" 文字（在元信息区域内）
  if (meta.isOriginal === undefined) {
    const metaArea = document.querySelector('#js_toobar3') ||
                     document.querySelector('.rich_media_meta_list');
    if (metaArea) {
      meta.isOriginal = metaArea.innerText.includes('原创');
    }
  }
  // 最终回退：全文搜索"原创"
  if (meta.isOriginal === undefined) {
    // 检查标题下方区域是否有"原创"标签
    const allSpans = document.querySelectorAll('span, em, label');
    for (const s of allSpans) {
      if (s.textContent.trim() === '原创' && s.offsetParent !== null) {
        meta.isOriginal = true;
        break;
      }
    }
  }
}

// ============================================================
// 五、智能正文提取（核心改进）
// ============================================================

function extractSmartArticle() {
  // 策略1：微信公众号文章 → 专用提取器（不用 Readability，微信 DOM 太复杂）
  if (window.location.hostname === 'mp.weixin.qq.com') {
    const wechatResult = extractWechatArticle();
    if (wechatResult && wechatResult.length > 100) {
      console.log('[Markdown Clipper] Used WeChat-specific extractor');
      return wechatResult;
    }
  }

  // 策略2：Mozilla Readability（适用于大多数普通网页）
  try {
    const reader = new Readability(document.cloneNode(true));
    const article = reader.parse();
    if (article && article.content && article.content.length > 200) {
      const md = htmlToMarkdown(article.content);
      console.log('[Markdown Clipper] Used Readability for extraction');
      return md;
    }
  } catch (e) {
    console.log('[Markdown Clipper] Readability failed:', e.message);
  }

  // 策略3：通用语义标签定位
  const candidate = findMainContent();
  if (candidate) {
    return cleanConvert(candidate);
  }

  // 策略4：最后降级——body
  return cleanConvert(document.body);
}

// ============================================================
// 核心转换函数：HTML → Markdown
// 设计原则：
//   - 只信任语义化 HTML 标签（<strong>/<b> 才加粗）
//   - 不检测任何行内样式或 class 名称
//   - 不丢失任何文本内容
//   - 保持段落结构完整
// ============================================================

/**
 * 统一的 HTML→Markdown 转换器
 * 用于：Readability 输出、微信文章、通用页面
 */
function htmlToMarkdown(htmlOrElement) {
  let rootEl;

  // 参数可能是 HTML 字符串或 DOM 元素
  if (typeof htmlOrElement === 'string') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlOrElement, 'text/html');
    rootEl = doc.body;
  } else {
    rootEl = htmlOrElement;
  }

  if (!rootEl) return '';

  const result = [];
  walkNode(rootEl, result, 0);
  return postProcess(result.join(''));
}

/**
 * 递归遍历 DOM 节点，生成 Markdown
 *
 * 设计原则：
 *   1. 只认语义标签（<strong>, <b>, <em>, <del> 等）—— 不检测 style/class
 *   2. 行内样式（style="font-weight:bold"）由 normalizeInlineFormats() 在预处理阶段转为 <strong>
 *   3. <section>/<p>/<div> 作为段落分隔符
 *   4. 文本节点原样保留，不做任何截断
 *   5. 图片保留，链接保留
 */
function walkNode(node, output, depth) {
  if (!node) return;

  // ===== 文本节点：直接输出文本 =====
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent;
    if (text) {
      // 压缩内部空白，但保留文字本身
      output.push(text.replace(/[\t\n\r]+/g, ' '));
    }
    return;
  }

  // 非 element 节点跳过
  if (node.nodeType !== Node.ELEMENT_NODE) return;

  const tag = node.tagName.toLowerCase();

  // ===== 黑名单标签：完全跳过（不输出任何内容）=====
  if (SKIP_TAGS.has(tag)) return;

  // ===== 隐藏元素跳过 =====
  try {
    if (node.offsetParent === null &&
        tag !== 'body' && tag !== 'html' &&
        getComputedStyle(node).display === 'none') {
      return;
    }
  } catch(e) {}

  // ===== 按标签类型处理 =====
  switch (tag) {

    // ----- 标题 -----
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      const level = parseInt(tag[1]);
      const headingText = collectText(node).trim();
      if (headingText) {
        output.push('\n\n' + '#'.repeat(level) + ' ' + headingText + '\n\n');
      }
      break;

    // ----- 段落 -----
    case 'p':
      output.push('\n\n');
      for (const child of node.childNodes) {
        walkNode(child, output, depth + 1);
      }
      output.push('\n');
      break;

    // ----- 微信文章的 section 容器（每个 section 通常是一个段落）-----
    case 'section':
      const sectionText = collectText(node).trim();
      if (sectionText.length > 5) {
        output.push('\n\n');
        for (const child of node.childNodes) {
          walkNode(child, output, depth + 1);
        }
        output.push('\n');
      } else {
        // 内容太短，当作内联元素处理
        for (const child of node.childNodes) {
          walkNode(child, output, depth + 1);
        }
      }
      break;

    // ----- 换行 -----
    case 'br':
      output.push('  \n');
      break;

    // ----- 分隔线 -----
    case 'hr':
      output.push('\n\n---\n\n');
      break;

    // ----- 加粗（语义标签，递归保留嵌套格式） -----
    case 'strong': case 'b': {
      const inner = [];
      for (const child of node.childNodes) {
        walkNode(child, inner, depth + 1);
      }
      const content = inner.join('');
      if (content.trim()) {
        output.push('**' + content.trim() + '**');
      }
      break;
    }

    // ----- 删除线/划线（递归保留嵌套格式） -----
    case 'del': case 's': case 'strike': {
      const inner = [];
      for (const child of node.childNodes) {
        walkNode(child, inner, depth + 1);
      }
      const content = inner.join('');
      if (content.trim()) {
        output.push('~~' + content.trim() + '~~');
      }
      break;
    }

    // ----- 斜体（递归保留嵌套格式） -----
    case 'em': case 'i': {
      const inner = [];
      for (const child of node.childNodes) {
        walkNode(child, inner, depth + 1);
      }
      const content = inner.join('');
      if (content.trim()) {
        output.push('*' + content.trim() + '*');
      }
      break;
    }

    // ----- 行内代码 -----
    case 'code':
      // 如果父节点是 pre，不单独处理（由 pre 统一处理）
      if (node.parentNode && node.parentNode.tagName.toLowerCase() !== 'pre') {
        output.push('`' + node.textContent.trim() + '`');
      } else {
        output.push(node.textContent);
      }
      break;

    // ----- 代码块 -----
    case 'pre':
      output.push('\n```\n' + node.textContent + '\n```\n');
      break;

    // ----- 图片 -----
    case 'img':
      const imgSrc = node.getAttribute('data-src') ||
                     node.getAttribute('src') ||
                     node.getAttribute('data-original') ||
                     '';
      const imgAlt = (node.getAttribute('alt') || '').trim();
      if (imgSrc && !imgSrc.startsWith('data:') && imgSrc.length > 3) {
        let finalSrc = imgSrc;
        if (finalSrc.startsWith('//')) finalSrc = 'https:' + finalSrc;
        output.push('\n![' + imgAlt + '](' + cleanUrl(finalSrc) + ')\n');
      }
      break;

    // ----- 链接 -----
    case 'a':
      const href = node.getAttribute('href') || '';
      const linkText = collectText(node);
      if (href && linkText && !href.startsWith('javascript:') && !href.startsWith('#')) {
        output.push('[' + linkText + '](' + cleanUrl(href) + ')');
      } else if (linkText) {
        output.push(linkText);
      }
      break;

    // ----- 列表 -----
    case 'ul':
      output.push('\n');
      renderList(node, output, false);
      output.push('\n');
      break;

    case 'ol':
      output.push('\n');
      renderList(node, output, true);
      output.push('\n');
      break;

    case 'li':
      // li 的渲染由 renderList 统一处理，这里不应被单独调用
      // 但如果发生了，按无序列表项处理
      output.push('- ' + collectText(node).trim() + '\n');
      break;

    // ----- 引用块 -----
    case 'blockquote':
      const quoteText = collectInline(node);
      if (quoteText.trim()) {
        output.push('\n> ' + quoteText.trim().replace(/\n/g, '\n> ') + '\n');
      }
      break;

    // ----- 表格 -----
    case 'table':
      output.push('\n\n' + tableToMd(node) + '\n\n');
      break;

    // ----- 通用容器（div, section, main 等） -----
    default:
      // 对于容器元素，直接递归处理子节点
      for (const child of node.childNodes) {
        walkNode(child, output, depth + 1);
      }
      break;
  }
}

/**
 * 渲染列表（有序或无序）
 */
function renderList(listEl, output, isOrdered) {
  const items = listEl.querySelectorAll(':scope > li');
  items.forEach((item, idx) => {
    const prefix = isOrdered ? (idx + 1).toString() + '. ' : '- ';
    // 列表项可能包含嵌套结构，需要保留子元素的格式
    const itemContent = [];
    for (const child of item.childNodes) {
      walkNode(child, itemContent, 0);
    }
    output.push(prefix + itemContent.join('').replace(/\n+/g, ' ').trim() + '\n');
  });
}

/**
 * DOM 预清洗：将行内样式（style="font-weight:bold"）规范化为语义标签（<strong>）
 *
 * 设计原则：
 * - 在 walkNode() 之前处理，让 walkNode() 只认语义标签
 * - 递归自顶向下处理（先处理父元素，再处理子元素）
 * - 避免重复包裹（已经是 <strong>/<em> 的不重复处理）
 */
function normalizeInlineFormats(container) {
  if (!container || container.nodeType !== Node.ELEMENT_NODE) return;

  function walk(el) {
    // 先递归处理所有子元素（确保子元素先被规范化）
    const children = Array.from(el.childNodes);
    children.forEach(child => {
      if (child.nodeType === Node.ELEMENT_NODE) {
        walk(child);
      }
    });

    // 再检查当前元素是否需要规范化
    if (el.nodeType !== Node.ELEMENT_NODE) return;

    const tag = el.tagName.toLowerCase();
    const style = (el.getAttribute('style') || '').toLowerCase();

    // 跳过已经是语义标签的元素
    if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i' || tag === 'del' || tag === 's' || tag === 'strike') {
      return;
    }

    // 防嵌套：如果祖先（3层内）已经是加粗/斜体元素，跳过
    let ancestor = el.parentElement;
    for (let i = 0; i < 3 && ancestor; i++) {
      const aTag = ancestor.tagName.toLowerCase();
      if (aTag === 'strong' || aTag === 'b' || aTag === 'em' || aTag === 'i') {
        return;
      }
      ancestor = ancestor.parentElement;
    }

    const hasBold = /\bfont-weight\s*:\s*(bold|[6-9]\d{2})/i.test(style);
    const hasItalic = /\bfont-style\s*:\s*italic/i.test(style);

    // 防整段加粗：只对短语级（≤50字符）的加粗做转换
    const textLen = (el.textContent || '').trim().length;
    if (hasBold && textLen > 50) {
      // 超过50字符的 span 可能是容器级样式，不是行内加粗 → 跳过
      return;
    }

    if (hasBold && hasItalic) {
      const strong = document.createElement('strong');
      const em = document.createElement('em');
      while (el.firstChild) em.appendChild(el.firstChild);
      strong.appendChild(em);
      if (el.parentNode) el.parentNode.replaceChild(strong, el);
    } else if (hasBold) {
      const strong = document.createElement('strong');
      while (el.firstChild) strong.appendChild(el.firstChild);
      if (el.parentNode) el.parentNode.replaceChild(strong, el);
    } else if (hasItalic) {
      const em = document.createElement('em');
      while (el.firstChild) em.appendChild(el.firstChild);
      if (el.parentNode) el.parentNode.replaceChild(em, el);
    }
  }

  walk(container);
}

/**
 * 收集元素内的所有纯文本（递归）
 * 用于：标题、加粗/斜体内容等需要纯文本的场景
 */
function collectText(el) {
  if (!el) return '';
  let parts = [];
  function crawl(n) {
    if (n.nodeType === Node.TEXT_NODE) {
      parts.push(n.textContent);
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      for (const c of n.childNodes) crawl(c);
    }
  }
  crawl(el);
  return parts.join('');
}

/**
 * 收集元素内的内联内容（保留基本格式）
 * 用于引用块等场景
 */
function collectInline(el) {
  if (!el) return '';
  let result = [];
  function crawl(n) {
    if (n.nodeType === Node.TEXT_NODE) {
      result.push(n.textContent);
    } else if (n.nodeType === Node.ELEMENT_NODE) {
      const t = n.tagName.toLowerCase();
      if (t === 'strong' || t === 'b') {
        result.push('**' + collectText(n) + '**');
      } else if (t === 'em' || t === 'i') {
        result.push('*' + collectText(n) + '*');
      } else if (t === 'br') {
        result.push('\n');
      } else {
        for (const c of n.childNodes) crawl(c);
      }
    }
  }
  crawl(el);
  return result.join('');
}

/**
 * 表格转 Markdown
 */
function tableToMd(tableEl) {
  const rows = tableEl.querySelectorAll('tr');
  if (rows.length === 0) return '';

  let lines = [];

  rows.forEach((row, ri) => {
    const cells = row.querySelectorAll('th, td');
    const texts = Array.from(cells).map(c =>
      c.textContent.trim().replace(/\|/g, '\\|').replace(/\n/g, ' ')
    );
    lines.push('| ' + texts.join(' | ') + ' |');

    if (ri === 0 && row.querySelector('th')) {
      lines.push('| ' + texts.map(() => '---').join(' | ') + ' |');
    }
  });

  return lines.join('\n');
}

/**
 * URL 清理（删除追踪参数）
 */
function cleanUrl(url) {
  try {
    const u = new URL(url);
    const trash = [
      'chksm', 'scene', 'from', 'isappinstalled',
      'utm_source', 'utm_medium', 'utm_campaign',
      'sharer', 'color_scheme', 'rd', 'keyword',
      'pwd', 'lang', 'sessionid', 'timestamp', 'signature',
      'wx_fmt', 'tp'
    ];
    trash.forEach(p => u.searchParams.delete(p));
    let clean = u.toString();
    clean = clean.replace(/#rd$/, '');
    clean = clean.replace(/#wechat_redirect$/, '');
    return clean;
  } catch (e) {
    return url;
  }
}

/**
 * 后处理：清理多余空白
 */
function postProcess(md) {
  return md
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim();
}

/**
 * cleanConvert：用于策略3和策略4的包装器
 */
function cleanConvert(element) {
  return htmlToMarkdown(element);
}

// ============================================================
// 六、微信文章专用提取
// ============================================================

function extractWechatArticle() {
  // 微信公众号正文容器（按优先级排序）
  const container = document.querySelector('#js_content') ||
                    document.querySelector('.rich_media_content');

  if (!container) return null;

  // 深克隆，避免修改原始页面 DOM
  const clone = container.cloneNode(true);

  // 清理克隆体中的干扰元素
  cleanWechatClone(clone);

  // 预清洗：将行内样式（style="font-weight:bold"）规范化为语义标签（<strong>）
  normalizeInlineFormats(clone);

  // 使用统一的 HTML→Markdown 转换器（不检测样式/class）
  const md = htmlToMarkdown(clone);

  return md && md.length > 100 ? md : null;
}

/**
 * 清理微信文章克隆体中的干扰元素
 * 但保留所有可见内容和图片
 */
function cleanWechatClone(clone) {
  // 删除不可见元素
  const removeSelectors = [
    'script', 'style', 'noscript', 'iframe', 'svg',
    '.rich_media_tool',     // 底部工具栏（分享/点赞等）
    '.reward_container',    // 打赏区域
    '#js_toobar3',          // 工具栏
    '.qr_code_pc',          // 二维码
    '.tips_global',         // 全局提示
    '[class*="ad_"]',       // 广告
    '[class*="sponsor"]',   // 赞助
    '#js_sponsor_ad_area',  // 赞助广告区
    '.weapp_media_link',    // 小程序卡片链接
    '.article_extend_info', // 文章扩展信息
    '.reward_qr_code',     // 打赏二维码
    'img[data-emoji]',      // 表情图片
  ];

  removeSelectors.forEach(sel => {
    try {
      clone.querySelectorAll(sel).forEach(el => el.remove());
    } catch(e) {}
  });

  // 删除 "阅读原文" 等底部推广文本
  const paragraphs = clone.querySelectorAll('p, section');
  paragraphs.forEach(el => {
    const text = el.textContent.trim();
    if (
      text.startsWith('阅读原文') ||
      text.startsWith('长按识别') ||
      text === '点赞' || text === '在看' ||
      text.match(/^点击(“|」)?阅读原文/) ||
      text.length <= 2 && !el.querySelector('img')
    ) {
      el.remove();
    }
  });

  // 解包包含 ▍ 章节标题的 blockquote
  // 微信文章用 <blockquote> 套 ▍ 行纯粹为了样式，Markdown 中不应输出为引用块
  clone.querySelectorAll('blockquote').forEach(bq => {
    const text = bq.textContent.trim();
    if (text.startsWith('▍') || text.startsWith('**▍')) {
      const parent = bq.parentNode;
      while (bq.firstChild) {
        parent.insertBefore(bq.firstChild, bq);
      }
      bq.remove();
    }
  });
}

// ============================================================
// 七、Readability 风格的主内容定位
// ============================================================

function findMainContent() {
  // 先尝试语义化标签
  const semanticSelectors = [
    'article',
    '[role="main"]',
    'main',
    '.post-content',
    '.article-content',
    '.entry-content',
    '.content-post',
  ];

  for (const sel of semanticSelectors) {
    const el = document.querySelector(sel);
    if (el && getVisibleTextLength(el) > 200) {
      return el;
    }
  }

  // 基于文本密度的评分算法
  const allElements = document.body.querySelectorAll(
    'div, section, article, main, p'
  );

  let bestScore = 0;
  let bestCandidate = null;

  for (const el of allElements) {
    // 跳过太小的元素
    if (el.offsetWidth < 100 || el.offsetHeight < 50) continue;

    const score = calcContentScore(el);

    // 惩罚非正文元素
    const className = (el.className || '').toLowerCase();
    const idName = (el.id || '').toLowerCase();

    if (BLOCK_PATTERNS.some(p => p.test(className + ' ' + idName))) {
      continue; // 直接跳过导航/侧边栏等
    }

    // 奖励：包含标题的元素
    const hasHeading = el.querySelector('h1, h2, h3, h4, h5, h6');
    if (hasHeading) score *= 1.5;

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = el;
    }
  }

  // 返回最佳候选，但需要比 body 小很多才有效
  if (bestCandidate && bestScore > 100 && bestCandidate !== document.body) {
    // 确保 bestCandidate 至少包含正文的大部分内容
    const totalBodyText = getVisibleTextLength(document.body);
    const candidateText = getVisibleTextLength(bestCandidate);
    if (candidateText > totalBodyText * 0.3) {
      return bestCandidate;
    }
  }

  // 降级到 body
  return document.body;
}

function calcContentScore(el) {
  let score = 0;

  // 使用 innerText（自动排除隐藏元素）
  const text = el.innerText || '';
  const textLen = text.length;

  // 文本长度得分
  score += Math.log(textLen + 1) * 20;

  // 段落得分
  const paragraphs = el.querySelectorAll('p');
  const meaningfulParagraphs = Array.from(paragraphs).filter(
    p => p.innerText.trim().length > 30
  );
  score += meaningfulParagraphs.length * 15;

  // 图片得分
  const images = el.querySelectorAll('img');
  score += images.length * 3;

  // 链接密度惩罚（导航通常有很多链接）
  const links = el.querySelectorAll('a');
  const linkTextLen = Array.from(links)
    .reduce((sum, a) => sum + (a.innerText || '').length, 0);
  const linkRatio = textLen > 0 ? linkTextLen / textLen : 0;
  if (linkRatio > 0.5) {
    score *= 0.3; // 链接太多，可能是导航
  }

  return Math.round(score);
}

// ============================================================
// 八、完整页面提取
// ============================================================

function extractFullPage() {
  // 克隆 body 后清理不可见元素
  const clone = document.body.cloneNode(true);
  cleanClone(clone);
  return htmlToMarkdown(clone);
}

// ============================================================
// 九、选中内容提取
// ============================================================

function extractSelection() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return '*（未选中任何内容）*';
  }

  const range = selection.getRangeAt(0);
  const fragment = range.cloneContents();
  const tempDiv = document.createElement('div');
  tempDiv.appendChild(fragment);
  return htmlToMarkdown(tempDiv);
}

// ============================================================
// 十、辅助函数
// ============================================================

// 计算可见文本长度（使用 innerText 排除不可见元素）
function getVisibleTextLength(el) {
  return (el.innerText || '').trim().length;
}

// 深度清理克隆节点
function cleanClone(clone) {
  // 移除脚本、样式、隐藏元素
  SKIP_TAGS.forEach(tag => {
    clone.querySelectorAll(tag).forEach(n => n.remove());
  });

  // 移除隐藏元素
  clone.querySelectorAll('[style*="display:none"], [style*="display: none"]')
    .forEach(n => n.remove());
  clone.querySelectorAll('[hidden], [aria-hidden="true"]')
    .forEach(n => n.remove());
}
