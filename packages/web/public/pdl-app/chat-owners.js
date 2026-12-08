/* Conversation owners: raw host pushes, held by the console, projected here. */
'use strict';
function chatOwnerData() {
  return chatDataSnapshot.project && chatDataSnapshot.project.chatOwners;
}
function chatOwnerMessageVM(x) {
  const message = chatMessageIndex.get(x.mid);
  if (!message || !message.extra) return x;
  const data = chatOwnerData(),
    extra = message.extra,
    blocks = extra.rich ? extra.rich.blocks : [],
    // which owner card this message carries is decided once, with the message's other cards (message-cards.ts)
    ownerBlock = x.ownerCard
      ? blocks.find(function (b) {
          return b.id === x.ownerCard.blockId;
        })
      : null,
    frustration = x.ownerCard && x.ownerCard.type === 'frustration' ? ownerBlock : null;
  if (frustration || (x.ownerCard && x.ownerCard.type === 'custody')) {
    const read = data && data.proposals[x.mid],
      r = read && read.value,
      kind = frustration ? 'frustration' : 'custody',
      status = r && (frustration ? r.issue.status : r.offer && r.offer.disposition),
      pending = status === (frustration ? 'draft' : 'pending'),
      coordinates = frustration
        ? { mid: x.mid }
        : r && r.offer
          ? { mid: x.mid, offerId: r.offer.offerId, sourceMessageRevision: r.sourceMessageRevision }
          : { mid: x.mid };
    const card = {
      ownerKind: kind,
      title: frustration ? frustration.title : message.content,
      offer: r && r.offer,
      first: frustration ? frustration.bodyMarkdown : '',
      firstKey: x.mid + ':owner',
      decisions: pending
        ? (frustration ? ['confirm', 'false-positive', 'skip'] : ['accept', 'refuse']).map(function (v) {
            return Object.assign({}, coordinates, { v: v, id: v === 'confirm' ? 'frustration-' + x.mid : '' });
          })
        : [],
      noticeText: (pending && data.proposalErrors[x.mid]) || (read && read.error) || '',
      // A confirmed failure continues as a public report in the same card: the GitHub plugin's issue draft card
      // (review, edit, create, publish, backlink) starts from the report the host cleaned.
      publish:
        frustration && r && r.report
          ? {
              type: 'card.community_issue_preview',
              mid: x.mid,
              threadId: S.thread,
              title: r.report.title,
              block: {
                id: frustration.id,
                kind: 'card',
                meta: {
                  kind: 'community_issue_preview',
                  proposedTitle: r.report.title,
                  proposedBody: r.report.bodyMarkdown,
                },
              },
            }
          : null,
      result:
        status && !pending
          ? {
              status:
                status === 'confirmed' || status === 'accepted'
                  ? 'approved'
                  : status === 'declined'
                    ? 'rejected'
                    : 'closed',
              reason: status,
              key: x.mid + ':owner-result',
            }
          : null,
    };
    x = Object.assign({}, x, { kind: 'proposal', card: card });
  }
  const cb = x.ownerCard && x.ownerCard.type === 'cbauth' ? ownerBlock : null;
  if (cb) {
    const m = cb.meta;
    x = Object.assign({}, x, {
      kind: 'cbauth',
      card: {
        markdown: cb.bodyMarkdown,
        reason: m.reason,
        member: chatRead('memberCatalog').find(function (c) {
          return c.id === m.catId;
        }) || { id: m.catId, name: m.catId, handle: '' },
        failedAt: m.failedAt,
        fallbackOk: m.fallbackOk,
      },
    });
  }
  if (extra.messageBundle) {
    const open = !!CS.messageBundles[x.mid],
      read = data && data.bundles[x.mid];
    x = Object.assign({}, x, {
      embeds: x.embeds.concat([
        {
          bundle: {
            id: x.mid,
            open: open,
            load: open ? (read ? read.load : 'loading') : '',
            items: open && read && read.value ? read.value.items : [],
          },
        },
      ]),
    });
  }
  return x;
}
let chatOnboardingSnapshot;
function syncChatOwners() {
  const data = chatOwnerData(),
    onboarding = data && data.onboarding;
  if (!onboarding || chatDataEqual(onboarding, chatOnboardingSnapshot)) return;
  chatOnboardingSnapshot = onboarding;
  const entry = onboarding.entry;
  if (
    entry.autoEligible &&
    (entry.status === 'not_started' || entry.status === 'pending') &&
    S.nativeSetupFrom !== 'members'
  ) {
    S.popOn.guide ??= false;
    S.nativeSetupFrom = 'guide';
    S.popOn.nativeSetup = true;
  } else if (S.nativeSetupFrom === 'guide' && (entry.status === 'completed' || entry.status === 'dismissed')) {
    S.popOn.nativeSetup = false;
  }
}
const quickStartPresets = ['cafe', 'focus', 'ideas'];
const quickStartOutput = 'clowder-first-show.html';
const quickStartRelayOrder = ['creative', 'architect', 'supplemental', 'reviewer'];

function resolveShowcaseHtmlPath(reference, workspace) {
  let path = reference
    .trim()
    .replace(/[.,;!?]+$/, '')
    .replace(/:\d+(?:-\d+)?$/, '')
    .replace(/\\/g, '/')
    .replace(/^\/(?=[a-z]:\/)/i, '');
  if (!/\.html?$/i.test(path)) return '';
  const root = workspace.root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^(?:\/|[a-z]:)/i.test(path)) {
    const windows = /^(?:[a-z]:|\/\/)/i.test(root);
    if (!(windows ? path.toLowerCase().startsWith(root.toLowerCase() + '/') : path.startsWith(root + '/'))) return '';
    path = path.slice(root.length + 1);
  }
  path = path.replace(/^\.\//, '');
  if (
    path.includes(':') ||
    path.split('/').some(function (part) {
      return !part || part === '.' || part === '..';
    })
  )
    return '';
  return workspace.prefix ? workspace.prefix + '/' + path : path;
}

function quickStartHtmlPath(text, workspace) {
  const escaped = h(text);
  const linked = Array.from(escaped.matchAll(/\]\(/g)).flatMap(function (match) {
    const destination = mdLinkDestination(escaped, match.index + 2);
    const target = destination && mdHrefTarget(destination.url);
    return target?.k === 'file' ? [target.v] : [];
  });
  const named = Array.from(text.matchAll(/[\x60<]([^\x60>\n]+)[\x60>]/g), function (match) {
    return match[1];
  });
  for (const reference of linked.concat(named, text.split(/[\s<>()\[\]\x60"'，。；]+/))) {
    const path = resolveShowcaseHtmlPath(reference, workspace);
    if (path) return path;
  }
  return '';
}

function quickStartWrittenHtmlPath(event, events, workspace) {
  if (
    event.type !== 'tool_result' ||
    (event.status !== 'ok' && event.status !== 'completed') ||
    !event.toolUseId ||
    !event.executionRef
  )
    return '';
  // Result events carry no name. Match the write call in the same execution before using its reported path.
  const call = events.find(function (entry) {
    return (
      entry.type === 'tool_use' && entry.toolUseId === event.toolUseId && entry.executionRef === event.executionRef
    );
  });
  if (
    !/^(?:write|edit|multiedit|apply_patch|write_file|write_text_file|edit_file|fs\/write_text_file)$/i.test(
      call?.toolName || '',
    )
  )
    return '';
  const output = quickStartHtmlPath(event.detail || '', workspace);
  if (output || !event.inputDetail) return output;
  try {
    const input = JSON.parse(event.inputDetail);
    const path = input?.file_path ?? input?.filePath ?? input?.path;
    return typeof path === 'string' ? resolveShowcaseHtmlPath(path, workspace) : '';
  } catch {
    return '';
  }
}

function syncQuickStartPreview(messages) {
  const q = S.quickStartShowcase;
  const canOpen = function () {
    return (
      q === S.quickStartShowcase && q.threadId === S.thread && q.launched && !q.autoOpenedPath && !q.userClosedPanel
    );
  };
  if (!q || !canOpen()) return;
  const ready = messages
    .filter(function (m) {
      return q.cats.some(function (cat) {
        return cat.id === m.catId;
      });
    })
    .flatMap(function (m) {
      const events = m.toolEvents || [];
      const paths = events.map(function (event) {
        return quickStartWrittenHtmlPath(event, events, q.workspace);
      });
      return m.isStreaming ? paths : [quickStartHtmlPath(m.content, q.workspace)].concat(paths);
    })
    .filter(Boolean);
  if (!ready.length) return;
  if (q.previewCandidates) {
    for (const path of ready) q.previewCandidates.add(path);
    return;
  }
  const candidates = (q.previewCandidates = new Set(ready));
  return (async function () {
    try {
      for (const path of candidates) {
        if (!canOpen()) break;
        // Only a new message delta can retry a path whose read is already in flight.
        candidates.delete(path);
        const opened = await A.wsFile({ p: path, w: q.workspace.id, preview: true, allowOpen: canOpen }).catch(
          chatActionFailure,
        );
        if (opened && canOpen()) {
          q.autoOpenedPath = path;
          break;
        }
      }
    } finally {
      q.previewCandidates = null;
    }
  })().catch(chatActionFailure);
}

function bindQuickStartShowcase() {
  let enterKey;
  const prefix = 'quickStart.showcase.';
  const welcome = VM.chatWelcome;
  const current = function () {
    const q = S.quickStartShowcase,
      chat = chatDataSnapshot.chat;
    return q &&
      q.threadId === S.thread &&
      q.threadId === chat.threadId &&
      !q.launched &&
      !q.dismissed &&
      !chat.loading &&
      !chat.messages.length
      ? q
      : null;
  };
  const pick = function (q, id) {
    q.selectedPresetId = id;
    q.promptText = tc(prefix + 'preset.' + id + '.prompt');
  };
  const openThread = async function (cats, projectPath, key) {
    const thread = await chatAction('qsCreateThread', {
      cats: JSON.stringify(
        cats.map(function (cat) {
          return cat.id;
        }),
      ),
      title: tc(prefix + 'threadTitle'),
      idempotencyKey: key,
      ...(projectPath ? { projectPath: projectPath } : {}),
    });
    return thread?.id && (await chatAction('thread', { id: thread.id })) !== false ? thread.id : '';
  };

  VM.chatWelcome = function () {
    return Object.assign({}, welcome(), { showQuickStart: !!current() });
  };
  VM.quickStartShowcase = function () {
    const q = current();
    return (
      q && {
        cats: q.cats,
        presets: quickStartPresets.map(function (id) {
          return { id: id, label: tc(prefix + 'preset.' + id + '.label'), selected: id === q.selectedPresetId };
        }),
        selectedPresetId: q.selectedPresetId,
        promptText: q.promptText,
        relay: q.relay,
        busy: q.busy,
        error: q.error,
        startLabel: tc(prefix + (q.needsWorkspace ? 'connect' : 'start')),
        startDisabled: !q.promptText.trim() || q.busy || !!chatDataSnapshot.chat.readonly,
        autoOpenedPath: q.autoOpenedPath,
      }
    );
  };
  A.qsEnter = async function (d) {
    if (d.from !== 'guide' || !d.cats.length) return false;
    const source = projectChatData(),
      projectPath =
        source.newProjectId ||
        source.threads.find(function (thread) {
          return thread.id === S.thread;
        })?.projectPath,
      threadId = await openThread(
        d.cats,
        projectPath === 'default' ? '' : projectPath,
        (enterKey ??= crypto.randomUUID()),
      );
    if (!threadId || !(await A.guideEntryComplete())) {
      toast(tc(prefix + 'error.thread'));
      return false;
    }
    const q = {
      threadId: threadId,
      cats: d.cats,
      relay: d.cats
        .map(function (cat) {
          return Object.assign({}, cat, { label: cat.name, handle: '@' + cat.handle.replace(/^@/, '') });
        })
        .sort(function (a, b) {
          return quickStartRelayOrder.indexOf(a.roleKind) - quickStartRelayOrder.indexOf(b.roleKind);
        }),
      dismissed: false,
      launched: false,
      autoOpenedPath: null,
      userClosedPanel: false,
      busy: false,
      error: '',
    };
    pick(q, quickStartPresets[0]);
    S.quickStartShowcase = q;
    enterKey = undefined;
    render(true);
    return true;
  };
  A.qsPickPreset = function (d) {
    const q = current(),
      id = d.id || d.v;
    if (!q || q.busy || !quickStartPresets.includes(id) || id === q.selectedPresetId) return;
    pick(q, id);
    render(true);
  };
  INPUTS.qsPromptInput = function (event) {
    const q = current();
    if (!q || q.busy) return;
    const hadText = !!q.promptText.trim();
    q.promptText = event.target.value;
    if (hadText !== !!q.promptText.trim()) render(true);
  };
  A.qsSkip = function () {
    const q = current();
    if (!q || q.busy) return;
    q.dismissed = true;
    render(true);
    focusField('chat-input');
  };
  A.qsStartCollab = async function () {
    const q = current();
    if (!q || VM.quickStartShowcase().startDisabled) return false;
    q.busy = true;
    q.error = '';
    render(true);
    try {
      const workspace = await chatAction('qsWorkspace');
      if (q.threadId !== S.thread) return false;
      if (workspace === false) {
        q.error = tc(prefix + 'error.workspace');
        return false;
      }
      if (!workspace?.id) {
        q.error = tc(prefix + 'error.workspace');
        if (!q.needsWorkspace) {
          q.needsWorkspace = true;
          return false;
        }
        const directory = await chatAction('qsPickDirectory');
        if (!directory?.path || q.threadId !== S.thread) return false;
        const thread = await openThread(q.cats, directory.path, crypto.randomUUID());
        if (!thread) {
          q.error = tc(prefix + 'error.thread');
          return false;
        }
        q.threadId = thread;
        q.needsWorkspace = false;
        q.error = '';
        return true;
      }
      const draft = CS.draft['chat-input'],
        chat = chatDataSnapshot.chat;
      if ((draft && draft !== q.submission) || chat.images?.length || chat.contexts?.length || chat.reply) {
        q.error = tc(prefix + 'error.send');
        return false;
      }
      const content = [
        q.relay
          .map(function (cat) {
            return cat.handle;
          })
          .join(' '),
        tc(prefix + 'handoff'),
        quickStartOutput,
        q.promptText.trim(),
      ].join('\n\n');
      q.submission = content;
      if ((await chatAction('compose', { v: content, pos: '0', composing: '0' })) === false || q.threadId !== S.thread)
        return false;
      const result = await chatAction('send');
      if (result === false || (q.threadId === S.thread && CS.draft['chat-input'] === content)) {
        q.error = tc(prefix + 'error.send');
        return false;
      }
      q.workspace = workspace;
      q.launched = true;
      if (q.threadId === S.thread) void syncQuickStartPreview(chatDataSnapshot.chat.messages);
      return true;
    } finally {
      q.busy = false;
      render(true);
    }
  };
  A.qsOpenPreview = function (d) {
    return A.wsFile({ p: d.path, w: d.worktreeId, preview: true, renderHtml: true });
  };
}
function bindChatOwners() {
  bindQuickStartShowcase();
  A.cafeVoteEnd = function () {
    return chatAction('cafeVoteEnd');
  };
  CS.messageBundles = {};
  A.messageBundleOpen = function (d) {
    const open = d.reload || !CS.messageBundles[d.id];
    CS.messageBundles[d.id] = open;
    render(true);
    return open ? chatAction('messageBundleOpen', { id: d.id }) : true;
  };
  A.cafeCandUndo = async function (d) {
    const ok = await chatAction('cafeCandUndo', d);
    if (ok !== false) CS.m.lib = 'pending';
    render(true);
    return ok;
  };
  A.cafeQueueOrder = function (d) {
    return chatAction('cafeQueueOrder', { keys: JSON.stringify(d.keys) });
  };
  const composer = VM.chatComposer;
  VM.chatComposer = function () {
    const vm = composer(),
      ids = chatDataSnapshot.chat.queue
        .filter(function (entry) {
          return entry.status === 'queued';
        })
        .map(function (entry) {
          return entry.id;
        });
    if (vm.queue)
      vm.queue.items.forEach(function (row) {
        row.orderable = ids.includes(row.key);
      });
    return vm;
  };
  A.cafeReveal = function (d) {
    dialog({
      kind: 'threadReveal',
      on: function () {
        return chatPort.action('cafeReveal', d);
      },
    });
  };

  A.cbAuthHideSimilar = function (d) {
    return chatAction('cbAuthHideSimilar', d);
  };
  const cbAuth = A.cbAuthOpen;
  A.cbAuthOpen = function (d, el) {
    settleHold(chatAction('cbAuthViewed'));
    return cbAuth(d, el);
  };
  const obsAfter = SET_AFTER['ws.obsV'];
  delete SET_AFTER['ws.obsV'];
  SET_AFTER['ws.obsV'] = function (v) {
    if (v === 'auth') settleHold(chatAction('cbAuthViewed'));
    return obsAfter(v);
  };
  A.proposalOwnerDecide = async function (d) {
    const r = await chatAction('proposalOwnerDecide', d);
    return r !== false && r.ok;
  };
  A.proposalOwnerRefresh = function (d) {
    return chatAction('proposalOwnerRefresh', d);
  };

  A.queueTargets = async function (d) {
    CS.queueTargets = { threadId: S.thread, entryId: d.entryId, selected: [], strategies: {} };
    dialog({ kind: 'queueTargets' });
    return A.queueTargetsRead();
  };
  function queueRead() {
    const s = CS.queueTargets,
      data = chatOwnerData();
    return s && data && data.queueTargets[JSON.stringify([s.threadId, s.entryId])];
  }
  A.queueTargetsRead = async function () {
    const s = CS.queueTargets,
      r = await chatAction('queueTargetsRead', { threadId: s.threadId, entryId: s.entryId });
    if (r !== false && r.value) {
      s.selected = r.value.source.targets
        .filter(function (t) {
          return t.actionable;
        })
        .map(function (t) {
          return t.targetCatId;
        });
      s.strategies = {};
      s.error = '';
      render(true);
    }
    return r;
  };
  VM.queueTargets = function () {
    const s = CS.queueTargets,
      r = queueRead();
    if (!s) return null;
    if (!r || r.load) return { load: r ? r.load : 'loading', error: r && r.error };
    if (s.error) return { load: 'error', error: s.error };
    const source = r.value.source,
      cats = r.value.cats,
      done = source.targets
        .filter(function (t) {
          return !t.actionable;
        })
        .map(function (t) {
          return t.targetCatId;
        });
    return {
      state: Object.assign({}, s, r.value),
      cats: projectChatData().cats,
      load: '',
      selected: s.selected,
      pool: cats.routableNow
        .concat(cats.routableNotJoined)
        .map(function (c) {
          return c.catId;
        })
        .filter(function (id) {
          return !done.includes(id);
        }),
      canSave: !!s.selected.length,
      targets: s.selected.map(function (id) {
        return { id: id, strategy: s.strategies[id] || 'guide_reply' };
      }),
      dispatched: source.targets
        .filter(function (t) {
          return !t.actionable;
        })
        .map(function (t) {
          return { id: t.targetCatId, state: t.status };
        }),
    };
  };
  A.queueTargetsSave = async function () {
    const s = CS.queueTargets,
      value = queueRead().value;
    try {
      await chatPort.action('queueTargetsSave', {
        threadId: s.threadId,
        entryId: s.entryId,
        value: JSON.stringify({
          sourceRecordId: value.source.sourceRecordId,
          observedPendingTargetIds: value.source.targets
            .filter(function (t) {
              return t.actionable;
            })
            .map(function (t) {
              return t.targetCatId;
            }),
          targets: s.selected.map(function (id) {
            return {
              targetCatId: id,
              strategy: s.strategies[id] || 'guide_reply',
              membershipAtOpen: value.cats.participants.some(function (p) {
                return p.catId === id;
              })
                ? 'member'
                : 'admit',
            };
          }),
        }),
      });
      S.dialog = null;
      render(true);
      return true;
    } catch (error) {
      s.error = error.message;
      render(true);
      return false;
    }
  };
  A.cafeDelivery = function (d, el) {
    const open = function (at) {
      CS.pop = { kind: 'delivery', threadId: d.threadId, sourceMessageId: d.sourceMessageId, up: false, span: 5 };
      popAnchor('chat.pop', at);
      settleHold(A.cafeDeliveryRead());
    };
    const host = el && el.closest('.chat, [data-grid], [data-c]');
    if (host) spotOpen('point', host, el.getBoundingClientRect(), open);
    else open(el);
  };
  A.cafeDeliveryRead = function () {
    const p = CS.pop,
      message = chatRead('chatStream').items.find(function (x) {
        return x.mid === p.sourceMessageId;
      });
    return chatAction('cafeDeliveryRead', {
      threadId: p.threadId,
      sourceMessageId: p.sourceMessageId,
      targets: JSON.stringify(
        message.delivery
          .filter(function (d) {
            return !d.cloud;
          })
          .map(function (d) {
            return d.who;
          }),
      ),
    });
  };
  A.cafeDeliveryRecover = async function (d) {
    const r = await chatAction('cafeDeliveryRecover', d);
    await A.cafeDeliveryRead();
    return r !== false && r.ok;
  };
  const pop = VM.chatPop;
  VM.chatPop = function () {
    const p = CS.pop;
    if (!p || p.kind !== 'delivery') return pop();
    const data = chatOwnerData(),
      key = JSON.stringify([p.threadId, p.sourceMessageId]),
      reads = data && data.delivery[key],
      message = chatRead('chatStream').items.find(function (x) {
        return x.mid === p.sourceMessageId;
      }),
      targets = message.delivery.map(function (d) {
        const r = d.cloud ? { value: { status: d.state } } : reads && reads[d.who];
        return Object.assign({}, d, {
          state: r && r.value ? r.value.status : 'unavailable',
          remediation: r && r.value && r.value.remediation,
          error: (r && r.error) || '',
          load: !d.cloud && !r,
        });
      });
    return {
      kind: 'delivery',
      typed: false,
      pos: { up: p.up, span: p.span, fit: false },
      page: 'delivery/',
      delivery: {
        load: targets.some(function (r) {
          return r.load;
        })
          ? 'loading'
          : targets.every(function (r) {
                return r.error;
              })
            ? 'error'
            : '',
        partial: targets.some(function (r) {
          return r.error;
        }),
        items: targets.map(function (r) {
          const unknown = r.canRepeat && ['unavailable', 'failed'].includes(r.state),
            state = unknown ? 'unknown' : r.state,
            error = data && data.deliveryErrors[key] && data.deliveryErrors[key][r.who],
            receipt = data && data.repeatReceipts[key] && data.repeatReceipts[key][r.who],
            remedy = r.remediation,
            plugin = remedy && remedy.kind === 'check_session_plugin';
          return {
            who: r.who,
            state: state,
            transportError: error || r.error,
            detail: r.detail,
            help: remedy
              ? tc(
                  'delivery.recovery.' +
                    (plugin ? (remedy.pluginDisabled ? 'pluginDisabled' : 'pluginCheck') : remedy.kind),
                  remedy.pluginId || '',
                )
              : error || r.error || (r.detail || []).join(' · '),
            settingsPage: plugin
              ? 'extItem-' + remedy.pluginId
              : remedy && remedy.kind === 'scoped_account_required'
                ? 'member-' + r.who
                : '',
            threadId: p.threadId,
            sourceMessageId: p.sourceMessageId,
            canRetry: !r.cloud && !r.error && state === 'failed' && !r.canRepeat,
            canRepeat: !r.cloud && !r.error && unknown,
            reply: r.mid,
            noReply: !r.mid,
            repeated: !!receipt,
          };
        }),
      },
    };
  };
  A.guideAdmission = function () {
    return chatAction('guideAdmission');
  };
  ['guideDismiss', 'guideEntryDismiss'].forEach(function (name) {
    A[name] = function () {
      return chatAction(name);
    };
  });
  A.guideNext = async function () {
    const entry = await chatAction('guideNext');
    if (entry === false) return false;
    S.popOn.guide = false;
    S.popOn.nativeSetup = entry.status === 'pending';
    render(true);
    return true;
  };
  A.guideEntryComplete = async function () {
    if ((await chatAction('guideEntryComplete')) === false) return false;
    S.popOn.nativeSetup = false;
    render(true);
    return true;
  };
  onStart('late', function () {
    if (chatPort.exportMids === undefined) return A.guideAdmission();
  });
  syncChatOwners();
}
