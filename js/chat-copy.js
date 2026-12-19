'use strict';
// A self-contained, local bookmarklet for copying/exporting one open ChatGPT conversation.
// No API requests, account credentials, external scripts or browser extension are involved.
window.ChatCopy = (function () {
    // Both functions below are serialized into the bookmark address. Keep their dependencies
    // inside the functions: the bookmark runs in ChatGPT's own page, not in SecureDoc.
    function collectChat(doc) {
        const messages = '[data-message-author-role="user"],[data-message-author-role="assistant"]';
        const turns = '[data-turn="user"],[data-turn="assistant"],[data-testid^="conversation-turn-"]';
        const bubbles = '.user-message-bubble-color,.user-message-bubble';
        const markdown = '.markdown';
        const roles = messages + ',' + turns;
        const root = Array.from(doc.querySelectorAll('main')).find(function (main) {
            return main.querySelector(roles + ',' + bubbles);
        }) || doc.body;
        if (!root) { return null; }

        function labelRole(value) {
            const label = value.trim().replace(/\s*[:：]$/, '').toLowerCase();
            if (/^(?:you said|you|вы сказали|вы|ви сказали|ви|user|пользователь|користувач)$/.test(label)) { return 'user'; }
            if (/^(?:chatgpt(?: said| сказал| сказала| сказав| відповів)?|assistant|ассистент|асистент)$/.test(label)) { return 'assistant'; }
            return null;
        }

        function speaker(node) {
            const role = node.getAttribute('data-message-author-role') || node.getAttribute('data-turn');
            if (role) { return role; }
            if (node.matches(bubbles)) { return 'user'; }
            if (node.matches(markdown)) { return 'assistant'; }
            if (node.matches(turns)) {
                for (const heading of node.querySelectorAll('h5,h6,.sr-only')) {
                    if (!heading.closest(bubbles + ',' + markdown)) {
                        const labelled = labelRole(heading.textContent);
                        if (labelled) { return labelled; }
                    }
                }
                // Recover turns whose article has a test ID but no role attribute or label,
                // even when other turns on the same page have explicit role metadata.
                if (node.querySelector(bubbles)) { return 'user'; }
                if (node.querySelector(markdown)) { return 'assistant'; }
            }
            return null;
        }

        function find(selector) {
            const found = [], chosen = new Set();
            root.querySelectorAll(selector).forEach(function (node) {
                if (node.closest('pre,code,[hidden],[inert],[aria-hidden="true"]')) { return; }
                if (!node.matches(messages) && node.matches(turns) && node.querySelector(messages)) { return; }
                for (let p = node.parentElement; p; p = p.parentElement) {
                    if (chosen.has(p)) { return; }
                }
                const role = speaker(node);
                if (role !== 'user' && role !== 'assistant') { return; }
                chosen.add(node);
                found.push({ role: role, node: node });
            });
            return found;
        }

        function both(list) {
            return list.some(function (m) { return m.role === 'user'; })
                && list.some(function (m) { return m.role === 'assistant'; });
        }

        let found = find(roles);
        if (!both(found) && root.querySelector(bubbles)) { found = find(roles + ',' + bubbles + ',' + markdown); }
        if (!both(found)) { return null; }

        // Build new, inert HTML containing only visible message content. Neither HTML downloads
        // nor clipboard fragments carry ChatGPT's interactive elements, IDs or arbitrary scripts.
        const out = doc.implementation.createHTMLDocument('');
        const keep = new Set(('p div br hr span b strong i em u s strike del sub sup small code pre blockquote ' +
            'h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table thead tbody tfoot tr td th caption colgroup col a ' +
            'figure figcaption img').split(' '));
        const drop = new Set(('script style link meta base title iframe object embed form input textarea button ' +
            'select option svg canvas video audio source track template noscript annotation annotation-xml').split(' '));
        const block = new Set(('p div br hr pre blockquote h1 h2 h3 h4 h5 h6 ul ol li dl dt dd table tr figure').split(' '));
        const mathNS = 'http://www.w3.org/1998/Math/MathML';

        function append(node, parent, turnRole) {
            if (node.nodeType === 3) { parent.appendChild(out.createTextNode(node.nodeValue)); return; }
            if (node.nodeType !== 1) { return; }
            const tag = node.localName.toLowerCase();
            if (drop.has(tag) || node.matches('[hidden],[inert],[aria-hidden="true"],.sr-only,[role="button"],[role="toolbar"]')) { return; }
            // Speaker headings in a turn wrapper label the UI, not the message itself.
            if (turnRole && node.matches('h1,h2,h3,h4,h5,h6') && !node.closest(bubbles + ',' + markdown)
                    && labelRole(node.textContent) === turnRole) { return; }
            const math = node.namespaceURI === mathNS;
            if (!math && !keep.has(tag)) {
                Array.from(node.childNodes).forEach(function (child) { append(child, parent, turnRole); });
                return;
            }
            if (tag === 'img' && !/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(node.getAttribute('src') || '')) {
                const alt = node.getAttribute('alt');
                if (alt) { parent.appendChild(out.createTextNode('[Image: ' + alt + ']')); }
                return; // never fetch an external image or a ChatGPT-only blob URL
            }
            const el = math ? out.createElementNS(mathNS, tag) : out.createElement(tag);
            if (tag === 'a') {
                const href = node.getAttribute('href') || '';
                if (/^(?:https?:\/\/|mailto:|tel:)/i.test(href)) { el.setAttribute('href', href); }
            }
            if (tag === 'img') {
                el.setAttribute('src', node.getAttribute('src'));
                el.setAttribute('alt', node.getAttribute('alt') || '');
            }
            ['colspan', 'rowspan', 'start', 'width', 'height'].forEach(function (name) {
                const value = node.getAttribute(name);
                if (value && /^\d{1,5}$/.test(value)) { el.setAttribute(name, value); }
            });
            if (math) {
                Array.from(node.attributes).forEach(function (attr) {
                    if (/^(?:display|dir|mathvariant|mathsize|displaystyle|scriptlevel|stretchy|fence|separator|form|movablelimits|accent|accentunder|largeop|symmetric|lspace|rspace|minsize|maxsize|linethickness|bevelled|rowspan|columnspan|columnalign|rowalign|columnspacing|rowspacing|notation|width|height|depth)$/.test(attr.name)
                            && /^[a-z0-9 .%+#-]{0,64}$/i.test(attr.value)) { el.setAttribute(attr.name, attr.value); }
                });
            }
            ['katex', 'katex-display', 'katex-mathml'].forEach(function (name) {
                if (node.classList.contains(name)) { el.classList.add(name); }
            });
            // Preserve semantic code, not the language/copy toolbar nested in ChatGPT's <pre>.
            const code = tag === 'pre' ? node.querySelectorAll('code') : [];
            (code.length === 1 ? [code[0]] : Array.from(node.childNodes)).forEach(function (child) { append(child, el, turnRole); });
            parent.appendChild(el);
        }

        function plain(node) {
            if (node.nodeType === 3) { return node.nodeValue; }
            if (node.localName === 'br') { return '\n'; }
            if (node.localName === 'pre') {
                const longest = (node.textContent.match(/`+/g) || []).reduce(function (n, run) { return Math.max(n, run.length); }, 2);
                const fence = '`'.repeat(longest + 1);
                return '\n' + fence + '\n' + node.textContent + '\n' + fence + '\n';
            }
            const text = Array.from(node.childNodes).map(plain).join('');
            return block.has(node.localName) ? '\n' + text + '\n' : text;
        }

        const accepted = [], text = [];
        found.forEach(function (m) {
            const article = out.createElement('article');
            article.setAttribute('data-turn', m.role);
            const heading = out.createElement('h5');
            heading.textContent = m.role === 'user' ? 'User:' : 'ChatGPT:';
            const content = out.createElement('div');
            content.setAttribute('data-message-author-role', m.role);
            const turnRole = m.node.matches(turns) && !m.node.matches(messages) ? m.role : null;
            Array.from(m.node.childNodes).forEach(function (child) {
                append(child, content, turnRole);
            });
            const bodyText = plain(content).replace(/\n{3,}/g, '\n\n').trim();
            if (!bodyText && !content.querySelector('img,math,hr')) { return; }
            article.append(heading, content);
            out.body.appendChild(article);
            accepted.push(m);
            text.push(heading.textContent + '\n' + (bodyText || '[Image]'));
        });
        return both(accepted) ? { html: out.body.innerHTML, text: text.join('\n\n'), count: accepted.length } : null;
    }

    async function exportChat(collect, downloadOnly) {
        if (location.protocol !== 'https:' || !['chatgpt.com', 'chat.openai.com'].includes(location.hostname)) {
            alert('Open a conversation on chatgpt.com, then click this bookmark.');
            return;
        }
        const data = collect(document);
        if (!data) {
            alert('No complete question–answer conversation found on this page. Open the chat and load its messages first.');
            return;
        }
        function notify(message) {
            const toast = document.createElement('div');
            toast.textContent = message;
            toast.setAttribute('role', 'status');
            toast.style.cssText = 'position:fixed;bottom:24px;right:24px;max-width:420px;padding:14px 20px;background:#202124;color:white;border-radius:10px;box-shadow:0 4px 18px #0004;font:14px/1.5 system-ui;z-index:2147483647';
            document.body.appendChild(toast);
            setTimeout(function () { toast.remove(); }, 7000);
        }
        function download() {
            const html = '<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT conversation</title>' +
                '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
                '<style>body{font:16px/1.6 system-ui;max-width:800px;margin:24px auto;padding:0 20px}article{margin:24px 0}pre,[data-message-author-role="user"]{white-space:pre-wrap}img{max-width:100%}h5{margin:0 0 8px}</style></head><body>' + data.html + '</body></html>';
            const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = (document.title || 'ChatGPT conversation').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 120) + '.html';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
        }
        if (downloadOnly) { download(); notify('Saved ' + data.count + ' loaded messages as HTML.'); return; }

        // The synchronous copy path works from a bookmark click without needing a persistent
        // clipboard permission. Restore the user's focus/selection immediately afterwards.
        const previous = document.activeElement;
        const selection = window.getSelection();
        const ranges = selection ? Array.from({ length: selection.rangeCount }, function (_, i) { return selection.getRangeAt(i).cloneRange(); }) : [];
        const field = document.createElement('textarea');
        field.value = data.text;
        field.style.cssText = 'position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0';
        document.body.appendChild(field);
        let handled = false, copied = false;
        const onCopy = function (event) {
            if (!event.clipboardData) { return; }
            event.clipboardData.setData('text/html', data.html);
            event.clipboardData.setData('text/plain', data.text);
            event.preventDefault();
            event.stopImmediatePropagation();
            handled = true;
        };
        window.addEventListener('copy', onCopy, true);
        try {
            field.focus({ preventScroll: true });
            field.select();
            copied = document.execCommand('copy') && handled;
        } catch (_) { /* try the modern Clipboard API below */ }
        finally {
            window.removeEventListener('copy', onCopy, true);
            field.remove();
            if (previous && previous.isConnected) { previous.focus({ preventScroll: true }); }
            if (selection && ranges.length) {
                selection.removeAllRanges();
                ranges.forEach(function (range) { selection.addRange(range); });
            }
        }
        if (!copied && navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
            try {
                await navigator.clipboard.write([new ClipboardItem({
                    'text/html': new Blob([data.html], { type: 'text/html' }),
                    'text/plain': new Blob([data.text], { type: 'text/plain' })
                })]);
                copied = true;
            } catch (_) { /* fall back to a local HTML file */ }
        }
        if (copied) { notify('Copied ' + data.count + ' loaded messages. Paste into SecureDoc with Ctrl+V.'); }
        else { download(); notify('Clipboard unavailable: saved the chat as HTML. Open it and copy the conversation.'); }
    }

    function address(download) {
        return 'javascript:' + encodeURIComponent('void (' + exportChat.toString() + ')(' + collectChat.toString() + ',' + Boolean(download) + ')');
    }

    const dialog = document.getElementById('chatgpt-copy-dialog');
    if (dialog) {
        const copyLink = document.getElementById('chatgpt-copy-bookmark');
        const saveLink = document.getElementById('chatgpt-save-bookmark');
        const field = document.getElementById('chatgpt-bookmark-address');
        copyLink.href = address(false);
        saveLink.href = address(true);
        [copyLink, saveLink].forEach(function (link) {
            link.addEventListener('click', function (event) {
                event.preventDefault(); // it is a bookmark to run on the ChatGPT tab, not here
                field.hidden = false;
                field.value = link.href;
                field.focus();
                field.select();
            });
        });
        document.getElementById('chatgpt-copy-help').addEventListener('click', function () { dialog.showModal(); });
        document.getElementById('chatgpt-copy-done').addEventListener('click', function () { dialog.close(); });
    }
    return Object.freeze({ collect: collectChat, address: address });
})();
