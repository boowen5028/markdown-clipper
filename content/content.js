// content.js - Markdown Clipper 内容提取脚本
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
  meta.url = window.location.href;
  meta.domain = window.location.hostname;

  // 清理标题（去掉 " - 某某网站" 后缀）
  const separators = [' | ', ' - ', ' — ', ' – '];
  for (const sep of separators) {
    const idx = meta.title.lastIndexOf(sep);
    if (idx > 0) {
      const suffix = meta.title.substring(idx + sep.length).trim();
      // 如果后缀像网站名（短或包含常见词），去掉
      if (suffix.length < 30 && !suffix.includes('。')) {
        meta.title = meta.title.substring(0, idx).trim();
        break;
      }
    }
  }

  // 作者
  const authorSelectors = [
    'meta[name="author"]',
    'meta[property="article:author"]',
    '[class*="author"][class*="name"]',
    '#js_author_name',
    '.rich_media_meta_text',
  ];
  for (const sel of authorSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      meta.author = (el.content || el.textContent || '').trim();
      if (meta.author) break;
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
// 五、智能正文提取（核心改进）
// ============================================================

function extractSmartArticle() {
  // 5.1 先尝试微信文章专用提取
  if (window.location.hostname === 'mp.weixin.qq.com') {
    const wechatResult = extractWechatArticle();
    if (wechatResult) return wechatResult;
  }

  // 5.2 使用 Readability 风格的提取算法
  const candidate = findMainContent();
  if (candidate) {
    return convertToMarkdown(candidate);
  }

  // 5.3 降级：提取 body 中排除非正文后的内容
  return convertToMarkdown(document.body);
}

// ============================================================
// 六、微信文章专用提取
// ============================================================

function extractWechatArticle() {
  // 微信公众号正文容器 ID
  const selectors = [
    '#js_content',
    '.rich_media_content',
    '#page-content',
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) {
      // 深克隆后清理不可见元素
      const clone = el.cloneNode(true);
      cleanClone(clone);
      const md = convertToMarkdown(clone);
      if (md.length > 100) return md;
    }
  }

  return null;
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
    if (hasHeading) score * 1.5;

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
  return convertToMarkdown(clone);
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
  return convertToMarkdown(tempDiv);
}

// ============================================================
// 十、HTML → Markdown 转换器（核心改进版）
// ============================================================

function convertToMarkdown(element) {
  let markdown = '';

  function walk(node, depth) {
    if (!node) return;

    // 跳过不可见元素
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName.toLowerCase();

      // 黑名单标签：完全跳过
      if (SKIP_TAGS.has(tag)) return;

      // 隐藏元素跳过
      if (node.style) {
        const display = node.style.display;
        const visibility = node.style.visibility;
        if (display === 'none' || visibility === 'hidden') return;
      }

      // 空元素跳过（<br>, <hr> 除外）
      if (['br', 'hr', 'img', 'input'].indexOf(tag) === -1) {
        const text = (node.innerText || '').trim();
        if (!text && !node.querySelector('img')) return;
      }
    }

    // 文本节点
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent.replace(/\s+/g, ' ');
      if (text.trim()) {
        markdown += text;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName.toLowerCase();
    const innerMd = getInnerMarkdown(node);

    switch (tag) {
      // ========== 标题 ==========
      case 'h1':
        markdown += '\n\n# ' + innerMd + '\n\n';
        break;
      case 'h2':
        markdown += '\n\n## ' + innerMd + '\n\n';
        break;
      case 'h3':
        markdown += '\n\n### ' + innerMd + '\n\n';
        break;
      case 'h4':
        markdown += '\n\n#### ' + innerMd + '\n\n';
        break;
      case 'h5':
        markdown += '\n\n##### ' + innerMd + '\n\n';
        break;
      case 'h6':
        markdown += '\n\n###### ' + innerMd + '\n\n';
        break;

      // ========== 段落 ==========
      case 'p':
        const pText = proccessInlineContent(node);
        if (pText.trim()) {
          markdown += '\n\n' + pText + '\n\n';
        }
        break;

      // ========== 换行 ==========
      case 'br':
        markdown += '  \n';
        break;

      // ========== 行内格式 ==========
      case 'strong':
      case 'b':
        markdown += '**' + innerMd + '**';
        break;
      case 'em':
      case 'i':
        markdown += '*' + innerMd + '*';
        break;
      case 'code':
        // 只处理行内 code，pre 中的 code 由 pre 处理
        if (node.parentElement && node.parentElement.tagName.toLowerCase() !== 'pre') {
          markdown += '`' + (node.textContent || '').trim() + '`';
        } else {
          markdown += (node.textContent || '');
        }
        break;
      case 'a': {
        let href = node.getAttribute('href') || '';
        // 去掉微信的追踪参数
        try {
          const url = new URL(href);
          url.searchParams.delete('chksm');
          url.searchParams.delete('scene');
          url.searchParams.delete('clicktime');
          href = url.toString();
        } catch (e) {}
        const linkText = innerMd.trim();
        if (linkText && href && !href.startsWith('javascript:')) {
          // 如果链接文本等于 URL，只显示 URL（避免 [https://...](https://...) 冗余）
          if (linkText === href) {
            markdown += href;
          } else {
            markdown += '[' + linkText + '](' + href + ')';
          }
        } else {
          markdown += linkText || href;
        }
        break;
      }
      case 'img': {
        // 微信图片优先使用 data-src
        let src = node.getAttribute('data-src') ||
                  node.getAttribute('src') ||
                  node.getAttribute('data-original') || '';
        const alt = (node.getAttribute('alt') || '').trim();
        if (src && !src.startsWith('data:')) {
          // 微信图片 URL 可能缺少协议
          if (src.startsWith('//')) src = 'https:' + src;
          markdown += '\n\n![' + alt + '](' + src + ')\n\n';
        }
        break;
      }

      // ========== 列表 ==========
      case 'ul':
        markdown += '\n';
        for (const li of node.querySelectorAll(':scope > li')) {
          const liText = proccessInlineContent(li);
          if (liText.trim()) markdown += '- ' + liText + '\n';
        }
        markdown += '\n';
        break;
      case 'ol':
        markdown += '\n';
        let idx = 1;
        for (const li of node.querySelectorAll(':scope > li')) {
          const liText = proccessInlineContent(li);
          if (liText.trim()) markdown += idx + '. ' + liText + '\n';
          idx++;
        }
        markdown += '\n';
        break;

      // ========== 引用 ==========
      case 'blockquote':
        markdown += '\n';
        // 临时收集 blockquote 内容
        let saved = markdown;
        markdown = '';
        for (const child of node.childNodes) walk(child, depth + 1);
        const quoteLines = markdown.trim();
        markdown = saved;
        if (quoteLines) {
          const lines = quoteLines.split('\n').filter(l => l.trim());
          lines.forEach(l => { markdown += '> ' + l + '\n'; });
          markdown += '\n';
        }
        break;

      // ========== 代码块 ==========
      case 'pre': {
        const codeEl = node.querySelector('code');
        const lang = detectLanguage(codeEl || node);
        const codeText = codeEl ? codeEl.textContent : node.textContent;
        markdown += '\n\n```' + lang + '\n' + codeText.trim() + '\n```\n\n';
        break;
      }

      // ========== 表格 ==========
      case 'table':
        markdown += '\n\n' + convertTable(node) + '\n\n';
        break;

      // ========== 分割线 ==========
      case 'hr':
        markdown += '\n\n---\n\n';
        break;

      // ========== 容器元素：递归处理子元素 ==========
      case 'div':
      case 'section':
      case 'article':
      case 'main':
      case 'span':
      case 'figure':
      case 'figcaption':
      case 'header':
      case 'footer':
      case 'aside':
      case 'nav':
        for (const child of node.childNodes) {
          walk(child, depth + 1);
        }
        break;

      // ========== 未知标签：递归处理 ==========
      default:
        for (const child of node.childNodes) {
          walk(child, depth + 1);
        }
    }
  }

  walk(element, 0);

  // 清理多余的空行
  markdown = markdown.replace(/\n{3,}/g, '\n\n');
  markdown = markdown.replace(/[ \t]+\n/g, '\n'); // 行尾空白
  markdown = markdown.trim();

  return markdown;
}

// ============================================================
// 十一、辅助函数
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

// 获取子元素的 Markdown（用于行内元素）
function getInnerMarkdown(el) {
  let result = '';
  for (const child of el.childNodes) {
    result += getInlineText(child);
  }
  return result.trim();
}

function getInlineText(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent.replace(/\s+/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (SKIP_TAGS.has(tag)) return '';

  switch (tag) {
    case 'strong': case 'b':
      return '**' + getInlineTextContent(node) + '**';
    case 'em': case 'i':
      return '*' + getInlineTextContent(node) + '*';
    case 'code':
      return '`' + (node.textContent || '').trim() + '`';
    case 'a': {
      let href = node.getAttribute('href') || '';
      try {
        const url = new URL(href);
        url.searchParams.delete('chksm');
        url.searchParams.delete('scene');
        href = url.toString();
      } catch (e) {}
      const text = getInlineTextContent(node);
      if (text && href && !href.startsWith('javascript:')) {
        return '[' + text + '](' + href + ')';
      }
      return text;
    }
    case 'img':
      return '';
    case 'br':
      return '  \n';
    default:
      return getInlineTextContent(node);
  }
}

function getInlineTextContent(el) {
  let text = '';
  for (const child of el.childNodes) {
    text += getInlineText(child);
  }
  return text;
}

// 处理块级元素的行内内容
function proccessInlineContent(blockEl) {
  let result = '';
  for (const child of blockEl.childNodes) {
    result += getInlineText(child);
  }
  return result.trim();
}

// 检测代码语言
function detectLanguage(el) {
  if (!el || !el.className) return '';
  const match = String(el.className).match(/(?:language|lang)-(\w+)/);
  return match ? match[1] : '';
}

// 转换表格
function convertTable(table) {
  let md = '';
  const rows = table.querySelectorAll('tr');
  if (rows.length === 0) return '';

  rows.forEach((row, i) => {
    const cells = row.querySelectorAll('th, td');
    const cellTexts = Array.from(cells).map(c => {
      let t = (c.innerText || c.textContent || '').trim();
      t = t.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      return t;
    });
    if (cellTexts.length > 0) {
      md += '| ' + cellTexts.join(' | ') + ' |\n';
    }
    // 表头后的分隔行
    if (i === 0 && cells.length > 0) {
      md += '| ' + Array(cells.length).fill('---').join(' | ') + ' |\n';
    }
  });

  return md;
}
