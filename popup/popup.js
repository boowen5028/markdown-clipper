// popup.js - 弹出面板逻辑

let currentMode = 'smart';
let extractedMarkdown = '';
let pageMetadata = {};

document.addEventListener('DOMContentLoaded', () => {
  initModeSelector();
  document.getElementById('copyBtn').addEventListener('click', copyToClipboard);
  document.getElementById('downloadBtn').addEventListener('click', downloadMarkdown);
  extractContent();
});

function initModeSelector() {
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentMode = btn.dataset.mode;
      extractContent();
    });
  });
}

function extractContent() {
  showPreview('loading', '正在提取内容...');

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) {
      showPreview('error', '无法获取当前标签页');
      return;
    }

    const tabId = tabs[0].id;

    // 先确保 content script 已注入
    chrome.scripting.executeScript({
      target: { tabId: tabId },
      files: ['content/content.js']
    }, () => {
      // 注入后发送消息
      chrome.tabs.sendMessage(tabId, { action: 'extract', mode: currentMode }, (response) => {
        if (chrome.runtime.lastError || !response) {
          showPreview('error', '无法连接页面，请刷新后重试');
          return;
        }

        if (response.success) {
          extractedMarkdown = response.markdown;
          pageMetadata = response.metadata || {};

          // 预设文件名：发布日期 + 标题（便于检索）
          document.getElementById('filename').value = buildDefaultFilename(pageMetadata);

          const preview = response.markdown.substring(0, 600);
          showPreview('success', preview);
        } else {
          showPreview('error', '提取失败: ' + (response.error || '未知错误'));
        }
      });
    });
  });
}

function showPreview(status, content) {
  const el = document.getElementById('preview');
  if (status === 'loading') {
    el.innerHTML = '<p class="placeholder">⏳ ' + escapeHtml(content) + '</p>';
  } else if (status === 'error') {
    el.innerHTML = '<p class="placeholder" style="color:#d32f2f;">❌ ' + escapeHtml(content) + '</p>';
  } else {
    el.innerHTML = '<pre style="white-space:pre-wrap;font-family:monospace;font-size:11px;margin:0;">' + escapeHtml(content) + '</pre>';
  }
}

function copyToClipboard() {
  const md = buildFullMarkdown();
  navigator.clipboard.writeText(md).then(() => {
    showNotification('✅ 已复制到剪贴板');
  }).catch(() => {
    showNotification('❌ 复制失败', 'error');
  });
}

function downloadMarkdown() {
  const md = buildFullMarkdown();
  const filename = document.getElementById('filename').value || pageMetadata.title || 'untitled';
  const tags = document.getElementById('tags').value;

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  chrome.downloads.download({
    url: url,
    filename: 'markdown-clipper/' + sanitizeFilename(filename) + '.md',
    saveAs: false
  }, (downloadId) => {
    if (chrome.runtime.lastError) {
      showNotification('❌ 下载失败: ' + chrome.runtime.lastError.message, 'error');
    } else {
      showNotification('✅ 文件已下载');
    }
    URL.revokeObjectURL(url);
  });
}

function buildFullMarkdown() {
  const now = new Date();
  const dateStr = now.toLocaleString('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });

  let body = '# ' + (pageMetadata.title || '无标题') + '\n\n';

  // ===== 引用块：来源元信息 =====
  body += '> **来源**: ' + (pageMetadata.url ? '[' + (pageMetadata.domain || pageMetadata.url) + '](' + pageMetadata.url + ')' : '未知') + '\n';

  // 微信公众号专用元数据
  if (pageMetadata.account) {
    body += '> **公众号**: ' + pageMetadata.account + '\n';
  }
  if (pageMetadata.author) {
    body += '> **作者**: ' + pageMetadata.author + '\n';
  }
  if (pageMetadata.publishTime) {
    body += '> **发布时间**: ' + pageMetadata.publishTime + '\n';
  }
  if (pageMetadata.isOriginal) {
    body += '> **原创**: 是\n';
  }

  body += '>\n'; // 空行分隔

  body += '---\n\n';
  body += extractedMarkdown;

  return body;
}

function showNotification(msg, type) {
  const n = document.createElement('div');
  n.textContent = msg;
  n.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);padding:8px 16px;border-radius:4px;font-size:12px;z-index:1000;color:#fff;' + (type === 'error' ? 'background:#f44336;' : 'background:#4caf50;');
  document.body.appendChild(n);
  setTimeout(() => n.remove(), 2500);
}

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function sanitizeFilename(s) {
  return s.replace(/[\/\\?%*:|"<>]/g, '-').substring(0, 200);
}

// 构造默认文件名：发布日期 + 标题
// 微信文章有发布时间 → 用发布时间；其他页面 → 用剪藏当天日期
// 格式：2026-08-03 永泰数能交付G4扩容工程重卡充电项目.md
function buildDefaultFilename(meta) {
  const title = (meta && meta.title ? meta.title : 'untitled').trim();
  let dateStr = formatPublishDate(meta && meta.publishTime);
  if (!dateStr) {
    const now = new Date();
    dateStr = now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0');
  }
  return dateStr + ' ' + title;
}

// 把 "2026年8月3日 11:08" 或 "2026年8月3日" 转为 "2026-08-03"
function formatPublishDate(publishTime) {
  if (!publishTime) return '';
  const m = String(publishTime).match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (m) {
    const y = m[1];
    const mo = m[2].padStart(2, '0');
    const d = m[3].padStart(2, '0');
    return y + '-' + mo + '-' + d;
  }
  return '';
}
