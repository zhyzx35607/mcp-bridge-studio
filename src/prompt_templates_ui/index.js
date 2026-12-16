export function createPromptTemplatesUI({ api, copyText, openResource, getServerId }) {
  function renderComposer(prompt, panel) {
    const form = document.createElement('form');
    form.className = 'prompt-form';
    form.setAttribute('aria-label', `${prompt.name} 的参数`);
    const argumentsList = Array.isArray(prompt.arguments) ? prompt.arguments : [];
    if (argumentsList.length) {
      const fields = document.createElement('div');
      fields.className = 'prompt-fields';
      for (const [index, argument] of argumentsList.entries()) {
        const label = document.createElement('label');
        label.className = 'field prompt-field';
        const caption = document.createElement('span');
        caption.className = 'field-label';
        caption.textContent = argument.required ? `${argument.name}（必填）` : `${argument.name}（可选）`;
        const input = document.createElement('input');
        input.className = 'field-control';
        input.name = argument.name;
        input.autocomplete = 'off';
        input.placeholder = argument.required ? '请填写参数' : '可留空';
        input.required = Boolean(argument.required);
        const hintId = `prompt-hint-${index}`;
        if (argument.description) input.setAttribute('aria-describedby', hintId);
        label.append(caption, input);
        if (argument.description) {
          const hint = document.createElement('span');
          hint.className = 'field-hint';
          hint.id = hintId;
          hint.textContent = argument.description;
          label.append(hint);
        }
        fields.append(label);
      }
      form.append(fields);
    } else {
      const note = document.createElement('p');
      note.className = 'no-arguments';
      note.textContent = '此提示词无需填写参数。';
      form.append(note);
    }

    const presets = document.createElement('section');
    presets.className = 'prompt-presets';
    const presetHeading = document.createElement('div');
    presetHeading.className = 'prompt-presets-heading';
    const presetTitle = document.createElement('strong');
    presetTitle.textContent = '常用参数组合';
    const presetHint = document.createElement('span');
    presetHint.textContent = '保存在当前浏览器中';
    presetHeading.append(presetTitle, presetHint);
    const presetControls = document.createElement('div');
    presetControls.className = 'prompt-preset-controls';
    const presetSelect = document.createElement('select');
    presetSelect.className = 'workflow-select';
    presetSelect.setAttribute('aria-label', '选择已保存的参数组合');
    const presetName = document.createElement('input');
    presetName.className = 'field-control prompt-preset-name';
    presetName.type = 'text';
    presetName.maxLength = 80;
    presetName.placeholder = '组合名称';
    presetName.setAttribute('aria-label', '参数组合名称');
    const savePreset = document.createElement('button');
    savePreset.type = 'button';
    savePreset.className = 'workflow-button secondary';
    savePreset.textContent = '保存组合';
    const deletePreset = document.createElement('button');
    deletePreset.type = 'button';
    deletePreset.className = 'workflow-button secondary';
    deletePreset.textContent = '删除';
    presetControls.append(presetSelect, presetName, savePreset, deletePreset);
    const presetStatus = document.createElement('span');
    presetStatus.className = 'prompt-preset-status';
    presetStatus.setAttribute('role', 'status');
    presets.append(presetHeading, presetControls, presetStatus);

    const presetStorageKey = `relay.prompt-workbench.arguments.${encodeURIComponent(getServerId() || 'current-server')}.${encodeURIComponent(prompt.name)}`;
    const readPresets = () => {
      try {
        const stored = JSON.parse(localStorage.getItem(presetStorageKey) || '[]');
        return Array.isArray(stored)
          ? stored.filter((item) => typeof item?.name === 'string' && isPlainObject(item.arguments))
          : [];
      } catch {
        return [];
      }
    };
    let savedPresets = readPresets();
    const renderPresets = (selectedName = '') => {
      presetSelect.replaceChildren(new Option('选择已保存的组合', ''));
      for (const preset of savedPresets) presetSelect.append(new Option(preset.name, preset.name));
      presetSelect.value = savedPresets.some((preset) => preset.name === selectedName) ? selectedName : '';
      deletePreset.disabled = !presetSelect.value;
    };
    const applyPreset = (preset) => {
      if (!preset) return;
      for (const argument of argumentsList) {
        const field = form.elements.namedItem(argument.name);
        if (field instanceof HTMLInputElement) field.value = preset.arguments[argument.name] ?? '';
      }
      presetStatus.textContent = `已载入“${preset.name}”。`;
    };
    renderPresets();
    presetSelect.addEventListener('change', () => applyPreset(savedPresets.find((preset) => preset.name === presetSelect.value)));
    savePreset.addEventListener('click', () => {
      const name = presetName.value.trim();
      if (!name) {
        presetStatus.textContent = '请先填写组合名称。';
        presetName.focus();
        return;
      }
      const values = Object.fromEntries(argumentsList.map((argument) => [
        argument.name,
        form.elements.namedItem(argument.name)?.value ?? '',
      ]));
      savedPresets = [{ name, arguments: values }, ...savedPresets.filter((entry) => entry.name !== name)];
      localStorage.setItem(presetStorageKey, JSON.stringify(savedPresets));
      renderPresets(name);
      presetStatus.textContent = `已保存“${name}”。`;
    });
    deletePreset.addEventListener('click', () => {
      const name = presetSelect.value;
      if (!name) return;
      savedPresets = savedPresets.filter((preset) => preset.name !== name);
      localStorage.setItem(presetStorageKey, JSON.stringify(savedPresets));
      renderPresets();
      presetStatus.textContent = `已删除“${name}”。`;
    });

    const actions = document.createElement('div');
    actions.className = 'prompt-actions';
    const submit = document.createElement('button');
    submit.className = 'run-button';
    submit.type = 'submit';
    submit.textContent = '生成对话';
    actions.append(submit);
    form.append(actions);

    const notice = document.createElement('div');
    notice.className = 'prompt-notice hidden';
    notice.setAttribute('role', 'status');
    const output = document.createElement('section');
    output.className = 'prompt-result hidden';
    output.setAttribute('aria-live', 'polite');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      submit.textContent = '正在读取模板…';
      notice.classList.add('hidden');
      notice.classList.remove('error');
      output.classList.add('hidden');
      try {
        const suppliedArguments = Object.fromEntries([...new FormData(form).entries()].filter(([, value]) => value !== ''));
        const payload = await api(`/api/prompt-templates/${encodeURIComponent(prompt.name)}/get`, {
          method: 'POST',
          body: JSON.stringify({ arguments: suppliedArguments }),
        });
        renderResult(payload.result, output, prompt.name);
      } catch (error) {
        notice.textContent = error instanceof Error ? error.message : '无法读取模板内容。';
        notice.classList.remove('hidden');
        notice.classList.add('error');
      } finally {
        submit.disabled = false;
        submit.textContent = '生成对话';
      }
    });
    panel.append(presets, form, notice, output);
  }

  function renderResult(result, output, promptName) {
    output.replaceChildren();
    output.classList.remove('hidden');
    const messages = Array.isArray(result?.messages) ? result.messages : [];
    const actions = document.createElement('div');
    actions.className = 'prompt-result-actions';
    const sourceNote = document.createElement('p');
    sourceNote.className = 'prompt-result-source';
    sourceNote.textContent = '以下内容由 MCP 服务器通过 prompts/get 返回。此处展示的是提示词消息，不是模型生成的答案。';
    const copyAll = document.createElement('button');
    copyAll.type = 'button';
    copyAll.className = 'workflow-button secondary';
    copyAll.textContent = '复制完整对话';
    copyAll.addEventListener('click', () => copyText(messagesAsText(messages), copyAll, '复制完整对话', ['已复制 ', '复制失败 ']));
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'workflow-button secondary';
    download.textContent = '下载 Markdown';
    download.addEventListener('click', () => downloadMarkdown(result, messages, promptName));
    actions.append(copyAll, download);

    const roles = [...new Set(messages.map((message) => String(message.role || 'message')))];
    for (const role of roles) {
      const roleMessages = messages.filter((message) => String(message.role || 'message') === role);
      const copyRole = document.createElement('button');
      copyRole.type = 'button';
      copyRole.className = 'workflow-button secondary';
      copyRole.textContent = `复制 ${role} 消息`;
      copyRole.addEventListener('click', () => copyText(messagesAsText(roleMessages), copyRole, `复制 ${role} 消息`, ['已复制 ', '复制失败 ']));
      actions.append(copyRole);
    }
    output.append(sourceNote, actions);

    if (result?.description) {
      const description = document.createElement('p');
      description.className = 'prompt-result-description';
      description.textContent = result.description;
      output.append(description);
    }
    if (!messages.length) {
      const empty = document.createElement('p');
      empty.className = 'no-arguments';
      empty.textContent = '服务器没有返回提示词消息。';
      output.append(empty);
      return;
    }
    messages.forEach((message, index) => {
      const messageCard = document.createElement('article');
      messageCard.className = 'prompt-message';
      const role = document.createElement('h3');
      role.textContent = message.role || `第 ${index + 1} 条消息`;
      const heading = document.createElement('div');
      heading.className = 'prompt-message-heading';
      const copyMessage = document.createElement('button');
      copyMessage.type = 'button';
      copyMessage.className = 'workflow-button secondary small prompt-message-copy';
      copyMessage.textContent = '复制此条消息';
      copyMessage.addEventListener('click', () => copyText(messagesAsText([message]), copyMessage, '复制此条消息', ['已复制 ', '复制失败 ']));
      heading.append(role, copyMessage);
      messageCard.append(heading);
      renderContent(message.content, messageCard);
      output.append(messageCard);
    });
  }

  function renderContent(content, target) {
    if (content?.type === 'text') {
      const text = document.createElement('pre');
      text.className = 'prompt-content-text';
      text.textContent = content.text || '';
      target.append(text);
    } else if (content?.type === 'image' || content?.type === 'audio') {
      const label = document.createElement('div');
      label.className = 'prompt-content-label';
      label.textContent = `${content.type === 'image' ? '图像' : '音频'}${content.mimeType ? ` · ${content.mimeType}` : ''}`;
      target.append(label);
      if (typeof content.data !== 'string' || !content.mimeType) return;
      const media = document.createElement(content.type === 'image' ? 'img' : 'audio');
      media.className = content.type === 'image' ? 'prompt-content-image' : 'prompt-content-audio';
      media.src = `data:${content.mimeType};base64,${content.data}`;
      if (content.type === 'image') media.alt = 'MCP 服务器返回的提示词图片内容';
      else media.controls = true;
      target.append(media);
    } else if (content?.type === 'resource') {
      const resource = content.resource || {};
      const label = document.createElement('div');
      label.className = 'prompt-content-label';
      label.textContent = `内嵌资源${resource.mimeType ? ` · ${resource.mimeType}` : ''}${resource.uri ? ` · ${resource.uri}` : ''}`;
      target.append(label);
      if (typeof resource.text === 'string') {
        const text = document.createElement('pre');
        text.className = 'prompt-content-text';
        text.textContent = resource.text;
        target.append(text);
      } else if (typeof resource.blob === 'string') {
        const link = document.createElement('a');
        link.className = 'prompt-resource-download';
        link.href = `data:${resource.mimeType || 'application/octet-stream'};base64,${resource.blob}`;
        link.download = resource.uri?.split('/').pop() || 'prompt-resource';
        link.textContent = '下载内嵌资源';
        target.append(link);
      } else {
        const note = document.createElement('p');
        note.className = 'prompt-content-label';
        note.textContent = '此资源没有可直接预览的文本或文件数据。';
        target.append(note);
      }
    } else if (content?.type === 'resource_link') {
      const details = document.createElement('p');
      details.className = 'prompt-content-label';
      details.textContent = [content.title || content.name || '资源链接', content.mimeType, content.uri].filter(Boolean).join(' · ');
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'prompt-resource-open workflow-button secondary';
      link.textContent = `在资源浏览器中打开：${content.title || content.name || content.uri}`;
      link.addEventListener('click', () => openResource({
        name: content.title || content.name || content.uri,
        title: content.title || content.name || content.uri,
        uri: content.uri,
        mimeType: content.mimeType,
        description: content.description || '',
        serverId: getServerId(),
      }));
      target.append(details, link);
    } else {
      const label = document.createElement('p');
      label.className = 'prompt-content-label';
      const type = content?.type || '未知';
      label.textContent = `非文本内容 · ${type}${content?.mimeType ? ` · ${content.mimeType}` : ''}`;
      target.append(label);
    }
  }

  function messagesAsText(messages) {
    return messages.map((message) => `${String(message.role || 'message').toUpperCase()}\n${contentAsText(message.content)}`).join('\n\n');
  }

  function contentAsText(content) {
    if (content?.type === 'text') return content.text || '';
    if (content?.type === 'resource') {
      const resource = content.resource || {};
      const metadata = [resource.mimeType, resource.uri].filter(Boolean).join(' · ');
      if (typeof resource.text === 'string') return `${metadata ? `内嵌文本资源 · ${metadata}\n` : ''}${resource.text}`;
      return `[非文本资源${metadata ? ` · ${metadata}` : ''}]`;
    }
    if (content?.type === 'resource_link') {
      return `[资源链接：${content.title || content.name || '未命名资源'}${content.mimeType ? ` · ${content.mimeType}` : ''}${content.uri ? ` · ${content.uri}` : ''}]`;
    }
    const labels = { image: '图像', audio: '音频', resource: '资源' };
    const label = labels[content?.type] || content?.type || '未知内容';
    const metadata = [content?.mimeType, content?.uri].filter(Boolean).join(' · ');
    return `[非文本内容：${label}${metadata ? ` · ${metadata}` : ''}]`;
  }

  function downloadMarkdown(result, messages, promptName) {
    const title = result?.name || result?.title || promptName || '提示词对话';
    const sections = [`# ${title}`];
    if (result?.description) sections.push(result.description);
    if (!messages.length) sections.push('服务器没有返回提示词消息。');
    for (const message of messages) {
      sections.push(`## ${String(message.role || 'message')}\n\n${contentAsText(message.content)}`);
    }
    const blob = new Blob([`${sections.join('\n\n')}\n`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const filename = String(title).replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-|-$/g, '') || '提示词对话';
    link.download = `${filename}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return { renderComposer };
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
