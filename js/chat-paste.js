'use strict';
// SecureDoc's conversation-aware clipboard adapter. It extends only the two paste entry points
// of DocHtml without modifying the files shared with webchat. Message bodies go
// through the original allow-list, and the layout uses existing tables, indents and font styles.
window.DocHtml = (function (base) {
    const BLOCKS = new Set(['p', 'hr', 'div', 'ul', 'ol', 'dl', 'blockquote', 'pre',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'figure', 'figcaption']);

    function parse(html) {
        return new DOMParser().parseFromString(String(html == null ? '' : html), 'text/html').body;
    }

    function paste(html, mediaUrl) {
        const source = html && html.nodeType === 1 ? html : parse(html);
        // Read the roles before the ordinary allow-list removes the source site's attributes.
        // Only a dialogue (both roles), not a single ChatGPT answer, gets the conversation layout.
        const messages = chatMessages(source);
        if (messages) {
            const chat = layoutChat(messages, mediaUrl);
            if (chat != null) { return chat; }
        }
        return base.paste(source, mediaUrl);
    }

    function pasteAction(clipboard) {
        const action = base.pasteAction(clipboard);
        if (!action || action.kind === 'image') { return action; }
        const text = action.kind === 'text' ? action.text : clipboard.getData('text/plain');
        const labelled = text && labelledChatHtml(text);
        if (!labelled) { return action; }
        if (action.kind === 'html') {
            const source = parse(action.html);
            // Prefer the actual rich selection. Do not reinterpret a dialogue example *inside*
            // an explicitly marked single ChatGPT message as the conversation itself.
            if (source.querySelector(CHAT_MESSAGE + ',' + CHAT_TURN) || chatMessages(source)) {
                return action;
            }
        }
        return { kind: 'html', html: labelled };
    }

    // ── ChatGPT conversations ──

    const CHAT_MESSAGE = '[data-message-author-role="user"],[data-message-author-role="assistant"]';
    const CHAT_TURN = '[data-turn="user"],[data-turn="assistant"],[data-testid^="conversation-turn-"]';
    const CHAT_BUBBLE = '.user-message-bubble-color,.user-message-bubble';
    const CHAT_MARKDOWN = '.markdown';
    const CHAT_LABELS = {
        'you said': 'user', 'you': 'user', 'user': 'user',
        'вы сказали': 'user', 'вы': 'user', 'пользователь': 'user',
        'ви сказали': 'user', 'ви': 'user', 'користувач': 'user',
        'chatgpt said': 'assistant', 'chatgpt': 'assistant', 'assistant': 'assistant',
        'chatgpt сказал': 'assistant', 'chatgpt сказала': 'assistant', 'ассистент': 'assistant',
        'chatgpt сказав': 'assistant', 'chatgpt відповів': 'assistant', 'асистент': 'assistant'
    };

    function chatLabel(value, isTurnHeading) {
        if (value.length > 80) { return null; }
        const match = /^(.+?)\s*[:：]$/.exec(value.trim());
        if (!match && !isTurnHeading) { return null; }
        const name = (match ? match[1] : value).trim().toLowerCase();
        return Object.prototype.hasOwnProperty.call(CHAT_LABELS, name) ? CHAT_LABELS[name] : null;
    }

    function turnSpeaker(turn) {
        // In some versions of the conversation DOM only data-testid identifies the article.
        // Infer the speaker inside that article, not from unrelated Markdown elsewhere on the page.
        for (const heading of turn.querySelectorAll('h5,h6,.sr-only')) {
            if (!heading.closest(CHAT_BUBBLE + ',' + CHAT_MARKDOWN)) {
                const role = chatLabel(heading.textContent, true);
                if (role) { return role; }
            }
        }
        if (turn.querySelector(CHAT_BUBBLE)) { return 'user'; }
        if (turn.querySelector(CHAT_MARKDOWN)) { return 'assistant'; }
        return null;
    }

    function hasBothChatRoles(messages) {
        return messages.some(function (m) { return m.role === 'user'; })
            && messages.some(function (m) { return m.role === 'assistant'; });
    }

    function markedMessages(root, selector) {
        const messages = [];
        const chosen = new Set();
        root.querySelectorAll(selector).forEach(function (node) {
            if (node.closest('pre,code,script,style,template,[hidden],[inert],[aria-hidden="true"]')) { return; }
            const messageRole = node.getAttribute('data-message-author-role');
            const turnRole = node.getAttribute('data-turn');
            const isTurn = node.matches(CHAT_TURN);
            // Prefer the actual messages inside a turn: its other descendants are the action
            // buttons, heading and other UI surrounding the message.
            if (!messageRole && isTurn && node.querySelector(CHAT_MESSAGE)) { return; }
            for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
                if (chosen.has(ancestor)) { return; }
            }
            const role = messageRole || turnRole || (node.matches(CHAT_BUBBLE) ? 'user'
                : node.matches(CHAT_MARKDOWN) ? 'assistant' : isTurn ? turnSpeaker(node) : null);
            if (role !== 'user' && role !== 'assistant') { return; }
            chosen.add(node);
            const content = node.cloneNode(true);
            if (!messageRole && isTurn) {
                content.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(function (heading) {
                    if (!heading.closest(CHAT_BUBBLE + ',' + CHAT_MARKDOWN)
                            && chatLabel(heading.textContent, true) === role) {
                        heading.remove();
                    }
                });
            }
            messages.push({ role: role, content: content });
        });
        return messages;
    }

    function chatMessages(root) {
        // Ctrl+A can copy the entire page, including its sidebar, footer and other Markdown
        // rendered outside the conversation. Prefer explicit message/turn roles in DOM order.
        const roles = CHAT_MESSAGE + ',' + CHAT_TURN;
        const main = Array.from(root.querySelectorAll('main')).find(function (node) {
            return node.querySelector(roles + ',' + CHAT_BUBBLE);
        }) || root;
        const messages = markedMessages(main, roles);
        if (hasBothChatRoles(messages)) { return messages; }

        // A clipped browser selection can retain only the inner bubble/Markdown blocks.
        // Use their class names only when the authoritative role markers are insufficient.
        if (main.querySelector(CHAT_BUBBLE)) {
            const fallback = markedMessages(main, roles + ',' + CHAT_BUBBLE + ',' + CHAT_MARKDOWN);
            if (hasBothChatRoles(fallback)) { return fallback; }
        }

        // Some clipboard producers strip data-* and classes but keep the speaker headings.
        // Keep the rich HTML between those headings, not a plain-text copy of the answer.
        const labels = 'h1,h2,h3,h4,h5,h6,p,div,span,strong,b';
        const markers = Array.from(root.querySelectorAll(labels)).filter(function (node) {
            if (node.closest('pre,code,blockquote,table,.markdown,' + CHAT_MESSAGE + ',' + CHAT_BUBBLE)) { return false; }
            const role = chatLabel(node.textContent);
            if (!role) { return false; }
            // Chromium may wrap a heading's text in a span; count only the outermost label.
            return !node.parentElement.matches(labels) || !chatLabel(node.parentElement.textContent);
        });
        if (!hasBothChatRoles(markers.map(function (node) { return { role: chatLabel(node.textContent) }; }))) {
            return null;
        }
        // Do not silently discard unrelated leading content of an ordinary pasted document.
        const range = root.ownerDocument.createRange();
        range.selectNodeContents(root);
        range.setEndBefore(markers[0]);
        if (range.toString().trim()) { return null; }
        return markers.map(function (marker, i) {
            range.selectNodeContents(root);
            range.setStartAfter(marker);
            if (markers[i + 1]) { range.setEndBefore(markers[i + 1]); }
            const container = root.ownerDocument.createElement('div');
            container.appendChild(range.cloneContents());
            return { role: chatLabel(marker.textContent), content: container };
        });
    }

    // Plain-text transcripts are usable when they have explicit speaker labels on separate lines
    // (or before a message on the same line). Unlabelled text cannot reliably tell who said what.
    // Return semantic markup so this takes the same sanitizing/layout path as browser selections.
    function labelledChatHtml(text) {
        const messages = [];
        let current = null, fence = null;
        for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
            const marker = !fence && /^\s*(?:#{1,6}\s+)?(?:\*\*)?([^:：]+[:：])(?:\*\*)?\s*(.*)$/.exec(line);
            const role = marker && chatLabel(marker[1]);
            if (role) {
                current = { role: role, lines: marker[2] ? [marker[2]] : [] };
                messages.push(current);
                continue;
            }
            if (!current) {
                if (line.trim()) { return null; }
                continue;
            }
            const tick = /^\s*(`{3,}|~{3,})/.exec(line);
            if (tick) {
                if (!fence) { fence = tick[1]; }
                else if (tick[1][0] === fence[0] && tick[1].length >= fence.length) { fence = null; }
            }
            current.lines.push(line);
        }
        if (!hasBothChatRoles(messages) || messages.some(function (m) { return !m.lines.join('\n').trim(); })) {
            return null;
        }
        const out = document.implementation.createHTMLDocument('');
        messages.forEach(function (m) {
            const node = out.createElement('div');
            node.setAttribute('data-message-author-role', m.role);
            const p = out.createElement('p');
            p.textContent = m.lines.join('\n').trim();
            node.appendChild(p);
            out.body.appendChild(node);
        });
        return out.body.innerHTML;
    }

    // Flatten the message's layout-only divs into paragraphs and semantic blocks. The source's
    // font and layout are replaced: the normal paste sanitizer keeps emphasis, lists, tables, MathML,
    // safe links and local images; the conversation sets its own font and geometry afterwards.
    function chatBlocks(root, mediaUrl) {
        root.querySelectorAll('[role="toolbar"],[role="button"],.sr-only').forEach(function (node) {
            node.remove();
        });
        root.querySelectorAll('pre').forEach(function (pre) {
            // ChatGPT's code block can have a language/copy toolbar inside <pre>. The actual
            // source is in <code>; keep its whitespace and highlighting semantics, not the UI.
            const code = pre.querySelectorAll('code');
            if (code.length === 1) { pre.replaceChildren(code[0]); }
        });
        const clean = parse(base.paste(root, mediaUrl));
        clean.querySelectorAll('[style],font').forEach(function (node) {
            node.style.removeProperty('font-family');
            node.style.removeProperty('font-size');
            if (!node.getAttribute('style')) { node.removeAttribute('style'); }
            if (node.localName === 'font') { node.removeAttribute('face'); }
        });
        const out = clean.ownerDocument;
        const blocks = [];
        function collect(container) {
            let paragraph = out.createElement('p');
            const flush = function () {
                if (paragraph.textContent.trim() || paragraph.querySelector('br,img,math')) {
                    blocks.push(paragraph);
                }
                paragraph = out.createElement('p');
            };
            Array.from(container.childNodes).forEach(function (node) {
                if (node.localName === 'div' || ((node.localName === 'span' || node.localName === 'font')
                        && node.querySelector('div,p,h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table,pre,figure,hr'))) {
                    flush();
                    collect(node);
                } else if (BLOCKS.has(node.localName)) {
                    flush();
                    blocks.push(node);
                } else {
                    paragraph.appendChild(node);
                }
            });
            flush();
        }
        collect(clean);
        blocks.forEach(function (block) {
            block.style.fontFamily = block.localName === 'pre' ? 'monospace' : 'Roboto Serif';
            if (block.localName === 'pre') { block.style.whiteSpace = 'pre-wrap'; }
            block.querySelectorAll('pre,code').forEach(function (code) { code.style.fontFamily = 'monospace'; });
        });
        return blocks;
    }

    function layoutChat(messages, mediaUrl) {
        const content = messages.map(function (m) {
            return { role: m.role, blocks: chatBlocks(m.content, mediaUrl) };
        }).filter(function (m) {
            return m.blocks.some(function (b) { return b.textContent.trim() || b.matches('hr') || b.querySelector('img,math,hr'); });
        });
        if (!hasBothChatRoles(content)) { return null; }

        // Match SecureDoc's existing document vocabulary (example.sdoc): an outer rounded cell,
        // questions in darker cells indented twice, answers in the outer cell. No new stored tags,
        // classes or styles are necessary, so old readers, save/open and HTML export still work.
        const out = document.implementation.createHTMLDocument('');
        function tableCell(parent, fill, radius) {
            const table = out.createElement('table');
            base.setTableRadius(table, radius);
            parent.appendChild(table);
            const cell = table.createTBody().insertRow().insertCell();
            cell.style.backgroundColor = fill;
            return cell;
        }
        function blank(parent) {
            const p = out.createElement('p');
            p.appendChild(out.createElement('br'));
            parent.appendChild(p);
        }
        const outer = tableCell(out.body, '#fafafa', 6);
        content.forEach(function (message, i) {
            if (i) { blank(outer); }
            let destination = outer;
            if (message.role === 'user') {
                for (let level = 0; level < 2; level++) {
                    const quote = out.createElement('blockquote');
                    quote.setAttribute('style', 'margin: 0 0 0 40px; border: none; padding: 0px');
                    destination.appendChild(quote);
                    destination = quote;
                }
                destination = tableCell(destination, '#f2f2f2', 0);
            }
            message.blocks.forEach(function (block) { destination.appendChild(block); });
        });
        blank(out.body); // a place for the caret after the dialogue, just like inserting a table
        return out.body.innerHTML;
    }

    return Object.freeze(Object.assign({}, base, { paste: paste, pasteAction: pasteAction }));
})(window.DocHtml);
