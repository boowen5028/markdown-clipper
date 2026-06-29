// background.js - 后台 service worker

// 监听扩展安装
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    console.log('Markdown Clipper 已安装');
  } else if (details.reason === 'update') {
    const version = chrome.runtime.getManifest().version;
    console.log(`Markdown Clipper 已更新到 ${version}`);
  }
});

// 监听来自 popup 或 content script 的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'download') {
    handleDownload(request.data, sendResponse);
    return true; // 保持消息通道开放（异步响应）
  }
  
  if (request.action === 'get_page_info') {
    // 从 content script 获取页面信息
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'get_metadata' }, (response) => {
          sendResponse(response);
        });
      }
    });
    return true;
  }
});

// 处理下载请求
function handleDownload(data, sendResponse) {
  try {
    const { markdown, filename, tags, metadata } = data;

    // 生成带 frontmatter 的完整 Markdown
    const fullMarkdown = generateFullMarkdown(markdown, tags, metadata);

    // 创建 Blob 并触发下载
    const blob = new Blob([fullMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    chrome.downloads.download({
      url: url,
      filename: `markdown-clipper/${sanitizeFilename(filename || 'untitled')}.md`,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        sendResponse({ success: false, error: chrome.runtime.lastError.message });
      } else {
        sendResponse({ success: true, downloadId: downloadId });
      }
      URL.revokeObjectURL(url);
    });
    
    return true; // 异步响应
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// 生成完整 Markdown（带 frontmatter）
function generateFullMarkdown(markdown, tags, metadata) {
  const now = new Date();
  const timestamp = now.toISOString();
  const formattedDate = now.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  });

  let fm = '---\n';
  fm += `title: "${metadata?.title || '无标题'}"\n`;
  fm += `source: "${metadata?.url || ''}"\n`;
  fm += `clipped_at: "${timestamp}"\n`;

  if (tags) {
    const tagList = tags.split(',').map(t => t.trim()).filter(Boolean);
    fm += `tags: [${tagList.map(t => `"${t}"`).join(', ')}]\n`;
  }

  fm += `domain: "${metadata?.domain || ''}"\n`;
  fm += '---\n\n';

  let body = `# ${metadata?.title || '无标题'}\n\n`;
  body += '> **来源**: ';
  body += metadata?.url ? `[${metadata.domain || metadata.url}](${metadata.url})` : '未知';
  body += '\n';
  body += `> **剪藏时间**: ${formattedDate}\n\n`;
  body += '---\n\n';
  body += markdown;

  return fm + body;
}

// 清理文件名中的非法字符
function sanitizeFilename(filename) {
  return filename.replace(/[\/\\?%*:|"<>]/g, '-').substring(0, 200);
}
