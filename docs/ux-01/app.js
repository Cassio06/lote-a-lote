(function () {
  'use strict';

  const DATA = window.UX01_DATA;

  const brlFormatter = new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
  const numFormatter = new Intl.NumberFormat('pt-BR');

  function formatBRL(cents) {
    if (cents === null || cents === undefined || Number.isNaN(cents)) {
      return 'Indisponível';
    }
    return brlFormatter.format(cents / 100);
  }

  function formatPct(num) {
    if (num === null || num === undefined || !Number.isFinite(num)) {
      return 'Indisponível';
    }
    return `${num.toFixed(1).replace('.', ',')}%`;
  }

  function formatDateBr(isoDate) {
    if (!isoDate) return 'Não informada';
    if (isoDate.includes('/')) return isoDate;
    const parts = String(isoDate).split('-');
    return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : isoDate;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function badgeHtml(label, tone = 'neutral', symbol = '') {
    const allowed = ['gain', 'attention', 'action', 'loss', 'neutral'];
    const safeTone = allowed.includes(tone) ? tone : 'neutral';
    const prefix = symbol ? `<span aria-hidden="true">${symbol}</span>` : '';
    return `<span class="hm-badge hm-badge-${safeTone}">${prefix}<span>${escapeHtml(label)}</span></span>`;
  }

  function statusSymbol(tone) {
    if (tone === 'gain') return '✓';
    if (tone === 'attention') return '!';
    if (tone === 'loss') return '×';
    if (tone === 'action') return '●';
    return '○';
  }

  function iconSvg(name, size = 18) {
    const attrs = `viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`;
    const paths = {
      dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"></rect><rect x="14" y="3" width="7" height="5" rx="1"></rect><rect x="14" y="12" width="7" height="9" rx="1"></rect><rect x="3" y="16" width="7" height="5" rx="1"></rect>',
      aquisicoes: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"></path><path d="m3.3 7 8.7 5 8.7-5M12 22V12"></path>',
      estoque: '<path d="M3 7h18M3 12h18M3 17h18"></path>',
      vendas: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"></path><path d="M3 6h18M16 10a4 4 0 0 1-8 0"></path>',
      trocas: '<path d="m16 3 4 4-4 4"></path><path d="M20 7H4"></path><path d="m8 21-4-4 4-4"></path><path d="M4 17h16"></path>',
      importar: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line>',
      plus: '<path d="M12 5v14M5 12h14"></path>',
      more: '<circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle>',
    };
    return `<svg ${attrs}>${paths[name] || paths.dashboard}</svg>`;
  }

  const PERIOD_META = {
    'dez-2026': { label: 'Dez/2026 (mês parcial · até 11/12)', months: ['2026-12'], isPartial: true },
    'nov-2026': { label: 'Nov/2026 (mês fechado)', months: ['2026-11'], isPartial: false },
    trimestre: { label: 'Últimos 3 meses (Out–Dez/2026)', months: ['2026-10', '2026-11', '2026-12'], isPartial: true },
    personalizado: { label: 'Intervalo personalizado (Jul–Dez/2026)', months: ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'], isPartial: true },
  };

  const SOURCE_LABELS = {
    app: 'Operações do aplicativo',
    legado: 'Histórico legado (planilhas)',
    consolidado: 'Consolidado conciliado',
  };

  const state = {
    route: 'dashboard',
    routeParam: null,
    themePreference: 'system',
    uiState: 'normal',

    acquisitions: JSON.parse(JSON.stringify(DATA.acquisitions)),
    inventory: JSON.parse(JSON.stringify(DATA.inventory)),
    reservations: JSON.parse(JSON.stringify(DATA.reservations)),
    sales: JSON.parse(JSON.stringify(DATA.sales)),
    trades: JSON.parse(JSON.stringify(DATA.trades)),
    importRows: JSON.parse(JSON.stringify(DATA.importSample.rows)),
    patrimonySnapshots: JSON.parse(JSON.stringify(DATA.importSample.patrimonySnapshots)),
    importBatches: JSON.parse(JSON.stringify(DATA.importSample.batchHistory)),

    // Dashboard state
    dashTab: 'geral',
    dashPeriod: 'dez-2026',
    dashSource: 'app',
    dashCategory: 'Todas',
    rankingMetric: 'volume',
    rankingMinSample: true,
    showPersonalAssets: false,
    drilldownScope: null, // { period, periodLabel, source, sourceLabel, category }

    // Aquisições filters & wizard
    acqFilterCost: 'todos',
    acqWizard: {
      step: 1,
      type: 'PC completo',
      title: 'PC Gamer RTX 4060 — Exemplo de cadastro',
      date: '2026-12-11',
      seller: 'Vendedor Exemplo E',
      costMode: 'conhecido',
      contractedReais: '3200,00',
      entryExpenseReais: '100,00',
      paymentMode: 'parcial',
      paidNowReais: '2000,00',
      cashDate: '2026-12-11',
      allocationMode: 'proporcional',
      components: [
        { name: 'GPU RTX 4060 8GB', category: 'GPU', condition: 'Seminovo', status: 'Disponível', weight: 1600, manualCents: 170000, defect: '' },
        { name: 'Processador Ryzen 5 5600', category: 'CPU', condition: 'Usado', status: 'Disponível', weight: 650, manualCents: 70000, defect: '' },
        { name: 'Placa-mãe B550M + 16GB RAM', category: 'Placa-mãe', condition: 'Usado', status: 'Aguardando avaliação', weight: 850, manualCents: 90000, defect: 'Verificar pasta térmica' },
      ],
    },

    // Estoque filters
    invSearch: '',
    invStatus: 'Todos',
    invCondition: 'Todas',
    invAge: 'Todas',
    invOrigin: 'Todas',
    invCategory: 'Todas',

    // Vendas & Reservas
    salesTab: 'vendas',
    saleWizard: {
      step: 1,
      mode: 'venda',
      fromReservationId: null,
      itemId: 'IT-003',
      customer: 'Comprador Exemplo 6',
      channel: 'WhatsApp / Retirada',
      competenceDate: '2026-12-11',
      expiresDate: '2026-12-16',
      grossReais: '1150,00',
      discountReais: '50,00',
      feesReais: '0,00',
      reusedDepositCents: 0,
      paidNowReais: '600,00',
      cashDate: '2026-12-11',
      paymentMethod: 'PIX',
      receivableDue: '2026-12-20',
    },

    // Trocas
    selectedTradeId: 'TR-2026-02',
    tradeWizard: {
      step: 1,
      preset: 'multipla',
      date: '2026-12-11',
      counterparty: 'Contraparte Exemplo Z',
      delivered: [
        { sku: 'HM-GPU-0006', name: 'GPU RTX 3070 8GB (GPU A)', origin: 'AQ-2026-04', costCents: 130000 },
        { sku: 'HM-PSU-0007', name: 'Fonte 750W Gold (Fonte A)', origin: 'AQ-2026-04', costCents: 20000 },
      ],
      received: [
        { name: 'GPU RTX 4060 Ti 8GB (GPU B)', condition: 'Seminovo', agreedReais: '1600,00' },
        { name: 'Fonte 650W 80+ Bronze (Fonte B)', condition: 'Usado', agreedReais: '200,00' },
      ],
      bootDirection: 'recebida', // recebida | paga | nenhuma
      bootReais: '550,00',
      bootStatus: 'liquidada', // liquidada | pendente
      bootDate: '2026-12-11',
      bootDueDate: '2026-12-20',
      expensesReais: '0,00',
    },

    // Importação
    importStep: 1,
    importMode: 'vendas', // vendas | estoque | patrimonio
    importSelectedFiles: ['f1', 'f2'],
    importFilter: 'todas',
    importConfirmedReport: null,
    importPendingRetryIds: [],
  };

  let lastFocusedBeforeModal = null;

  function parseReaisToCents(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).trim().replace(/[R$\s]/g, '');
    if (!cleaned) return null;
    const normalized = cleaned.includes(',') ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned;
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.round(parsed * 100);
  }

  function centsToInput(cents) {
    if (cents === null || cents === undefined) return '';
    return (cents / 100).toFixed(2).replace('.', ',');
  }

  function allocateLargestRemainder(totalCents, weights) {
    const sum = weights.reduce((acc, w) => acc + Math.max(0, Number(w) || 0), 0);
    if (sum <= 0 || totalCents <= 0) return weights.map(() => 0);
    const exact = weights.map((w, idx) => {
      const raw = (totalCents * Math.max(0, Number(w) || 0)) / sum;
      const floor = Math.floor(raw);
      return { idx, floor, remainder: raw - floor };
    });
    const remaining = totalCents - exact.reduce((acc, item) => acc + item.floor, 0);
    const sorted = [...exact].sort((a, b) => (b.remainder - a.remainder) || (a.idx - b.idx));
    for (let i = 0; i < remaining; i++) {
      sorted[i].floor += 1;
    }
    return exact.map((e) => e.floor);
  }

  // Tema (Sistema / Claro / Escuro)
  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
  }

  function applyTheme(pref) {
    state.themePreference = pref;
    const resolved = resolveTheme(pref);
    document.documentElement.setAttribute('data-theme', resolved);
    const meta = document.getElementById('meta-theme-color');
    if (meta) {
      meta.setAttribute('content', resolved === 'dark' ? '#111317' : '#f4f6f9');
    }
    try {
      window.localStorage.setItem('hm-ux01-theme', pref);
    } catch {
      // Mantém preferência na sessão atual quando o armazenamento estiver indisponível.
    }
    document.querySelectorAll('[data-theme-select]').forEach((el) => {
      if (el.value !== pref) el.value = pref;
    });
  }

  function initTheme() {
    let saved = 'system';
    try {
      const raw = window.localStorage.getItem('hm-ux01-theme');
      if (raw === 'system' || raw === 'light' || raw === 'dark') saved = raw;
    } catch {
      saved = 'system';
    }
    applyTheme(saved);
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) {
        mq.addEventListener('change', () => {
          if (state.themePreference === 'system') applyTheme('system');
        });
      }
    }
  }

  // Toast acessível (não intercepta cliques e limita a 2 avisos)
  function showToast(message) {
    const region = document.getElementById('toast-region');
    if (!region) return;
    while (region.children.length >= 2) {
      region.firstElementChild.remove();
    }
    const item = document.createElement('div');
    item.className = 'hm-toast';
    item.textContent = message;
    region.appendChild(item);
    window.setTimeout(() => {
      item.remove();
    }, 4500);
  }

  // =========================================================================
  // MODAL COM FOCUS TRAP REAL (Tab / Shift+Tab / Escape / inert no fundo)
  // =========================================================================
  function getModalFocusableElements() {
    const dialog = document.getElementById('modal-dialog');
    if (!dialog) return [];
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return [...dialog.querySelectorAll(selector)].filter((el) => {
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    });
  }

  function setBackgroundInert(isInert) {
    const shell = document.querySelector('.hm-shell');
    const bnav = document.getElementById('bottom-nav');
    [shell, bnav].forEach((el) => {
      if (!el) return;
      el.inert = isInert;
      if (isInert) {
        el.setAttribute('aria-hidden', 'true');
      } else {
        el.removeAttribute('aria-hidden');
      }
    });
  }

  function openModal({ title, subtitle = '', bodyHtml, footerHtml = '' }) {
    const backdrop = document.getElementById('modal-backdrop');
    if (backdrop.hidden) {
      lastFocusedBeforeModal = document.activeElement;
    }
    const dialog = document.getElementById('modal-dialog');
    document.getElementById('modal-title').textContent = title;
    const subEl = document.getElementById('modal-subtitle');
    subEl.textContent = subtitle;
    subEl.hidden = !subtitle;
    document.getElementById('modal-body').innerHTML = bodyHtml;
    document.getElementById('modal-footer').innerHTML = footerHtml;
    backdrop.hidden = false;
    setBackgroundInert(true);

    const focusables = getModalFocusableElements();
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      dialog.focus();
    }
  }

  function closeModal(restoreFocus = true) {
    const backdrop = document.getElementById('modal-backdrop');
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    setBackgroundInert(false);

    if (restoreFocus && lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal)) {
      const style = window.getComputedStyle(lastFocusedBeforeModal);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        lastFocusedBeforeModal.focus();
        lastFocusedBeforeModal = null;
        return;
      }
    }
    lastFocusedBeforeModal = null;
    if (restoreFocus) {
      const main = document.getElementById('conteudo-principal');
      if (main) main.focus();
    }
  }

  function openFutureStageNotice(featureName, stageId, explanation) {
    openModal({
      title: featureName,
      subtitle: `Recurso planejado para a etapa ${stageId}`,
      bodyHtml: `
        <div class="hm-callout hm-callout-action">
          <div class="hm-callout-title">Fora da simulação funcional de UX-01</div>
          <p>${escapeHtml(explanation)}</p>
        </div>
        <p class="hm-page-desc">Este protótipo existe para validar o desenho, os rótulos e a navegação antes do desenvolvimento em banco e backend.</p>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-primary" data-close-modal>Entendi</button>`,
    });
  }

  function openNewOperationModal() {
    openModal({
      title: 'Nova operação',
      subtitle: 'Escolha o fluxo para abrir no protótipo',
      bodyHtml: `
        <div class="hm-op-grid">
          <button type="button" class="hm-op-btn" data-nav-close="aquisicao-nova">
            <strong>Nova aquisição</strong>
            <span>PC completo, kit, lote ou peça avulsa com alocação de custo</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-sale-mode="venda">
            <strong>Nova venda</strong>
            <span>Saída por competência, taxas, pagamento e recebível separados</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-sale-mode="reserva">
            <strong>Nova reserva com sinal</strong>
            <span>Bloqueia o item e registra sinal no caixa sem reconhecer lucro</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="troca-nova">
            <strong>Nova troca</strong>
            <span>Troca 1:1 ou múltipla (GPU + fonte) com volta e rastreio de origem</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="importar">
            <strong>Importar planilha XLSX/CSV</strong>
            <span>Mapeamento, prévia editável, conflitos e confirmação seletiva</span>
          </button>
        </div>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Fechar</button>`,
    });
  }

  function openMobileMoreModal() {
    openModal({
      title: 'Mais seções e preferências',
      subtitle: 'Todas as jornadas também ficam disponíveis no celular',
      bodyHtml: `
        <div class="hm-op-grid">
          <button type="button" class="hm-op-btn" data-nav-close="aquisicoes">
            <strong>Aquisições e lotes</strong>
            <span>Lista de compras, alocação pendente e detalhe do lote</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="trocas">
            <strong>Trocas e linhagem</strong>
            <span>Troca 1:1, troca múltipla (D-07) e rastreio até revenda</span>
          </button>
          <button type="button" class="hm-op-btn" data-nav-close="importar">
            <strong>Importar dados (XLSX/CSV)</strong>
            <span>Assistente de migração e patrimônio histórico opcional</span>
          </button>
          <button type="button" class="hm-op-btn" data-open-decisions-from-modal>
            <strong>Decisões em aberto</strong>
            <span>Mapa de D-04, D-05, D-06, D-07, D-14, D-19 e D-22</span>
          </button>
        </div>
        <hr class="hm-divider">
        <div class="hm-form-grid">
          <div class="hm-field">
            <label class="hm-label" for="modal-theme-select">Tema visual</label>
            <select id="modal-theme-select" class="hm-select" data-theme-select>
              <option value="system" ${state.themePreference === 'system' ? 'selected' : ''}>Sistema (aparelho)</option>
              <option value="light" ${state.themePreference === 'light' ? 'selected' : ''}>Claro</option>
              <option value="dark" ${state.themePreference === 'dark' ? 'selected' : ''}>Escuro (grafite)</option>
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="modal-state-select">Simular estado da tela</label>
            <select id="modal-state-select" class="hm-select" data-ui-state-select>
              <option value="normal" ${state.uiState === 'normal' ? 'selected' : ''}>Normal (exemplos)</option>
              <option value="empty" ${state.uiState === 'empty' ? 'selected' : ''}>Estado vazio</option>
              <option value="loading" ${state.uiState === 'loading' ? 'selected' : ''}>Carregando…</option>
              <option value="error" ${state.uiState === 'error' ? 'selected' : ''}>Erro recuperável</option>
            </select>
          </div>
        </div>
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Fechar</button>`,
    });
  }

  function openDecisionsModal() {
    const itemsHtml = DATA.pendingDecisions
      .map(
        (d) => `
        <div class="hm-panel-subtle">
          <div class="hm-record-head">
            <strong class="hm-record-title">${escapeHtml(d.id)} · ${escapeHtml(d.title)}</strong>
            ${badgeHtml(d.impact, 'attention', '!')}
          </div>
          <p class="hm-hint" style="margin-top:0.35rem;color:var(--hm-text-secondary)">${escapeHtml(d.detail)}</p>
        </div>
      `
      )
      .join('');
    openModal({
      title: 'Decisões em aberto que impactam as jornadas',
      subtitle: 'Nenhuma regra financeira entra em vigor por aparecer neste protótipo.',
      bodyHtml: `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Validação de UX-01 antes de EST-01</div>
          <p>As marcações de decisão nas telas servem para Cássio confirmar o fluxo e aprovar as regras pendentes antes da implementação no banco e no domínio.</p>
        </div>
        ${itemsHtml}
      `,
      footerHtml: `<button type="button" class="hm-btn hm-btn-primary" data-close-modal>Fechar</button>`,
    });
  }

  // Navegação e hash URL
  function navigate(route, param = null, pushHash = true) {
    state.route = route;
    state.routeParam = param;
    if (pushHash) {
      const targetHash = param ? `#${route}/${encodeURIComponent(param)}` : `#${route}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
    renderApp();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function syncRouteFromHash(forceRender = false) {
    const raw = (window.location.hash || '#dashboard').replace(/^#/, '');
    const [routePart, paramPart] = raw.split('/');
    const valid = [
      'dashboard',
      'aquisicoes',
      'aquisicao-nova',
      'aquisicao-detalhe',
      'estoque',
      'item-detalhe',
      'vendas',
      'venda-nova',
      'trocas',
      'troca-nova',
      'importar',
    ];
    const nextRoute = valid.includes(routePart) ? routePart : 'dashboard';
    const nextParam = valid.includes(routePart) && paramPart ? decodeURIComponent(paramPart) : null;
    if (!forceRender && state.route === nextRoute && state.routeParam === nextParam) {
      return;
    }
    state.route = nextRoute;
    state.routeParam = nextParam;
    renderApp();
  }

  function focusStepHeading() {
    const heading = document.querySelector('[data-step-heading]');
    if (heading && typeof heading.focus === 'function') {
      heading.focus();
    }
  }

  function isNavSectionActive(navId) {
    if (navId === 'aquisicoes') return ['aquisicoes', 'aquisicao-nova', 'aquisicao-detalhe'].includes(state.route);
    if (navId === 'estoque') return ['estoque', 'item-detalhe'].includes(state.route);
    if (navId === 'vendas') return ['vendas', 'venda-nova'].includes(state.route);
    if (navId === 'trocas') return ['trocas', 'troca-nova'].includes(state.route);
    return state.route === navId;
  }

  function renderNavigation() {
    const groups = [
      { label: 'Visão geral', items: [{ id: 'dashboard', label: 'Dashboard', icon: 'dashboard' }] },
      {
        label: 'Operações',
        items: [
          { id: 'aquisicoes', label: 'Aquisições', icon: 'aquisicoes' },
          { id: 'vendas', label: 'Vendas e reservas', icon: 'vendas' },
          { id: 'trocas', label: 'Trocas', icon: 'trocas' },
        ],
      },
      {
        label: 'Acervo e migração',
        items: [
          { id: 'estoque', label: 'Estoque', icon: 'estoque' },
          { id: 'importar', label: 'Importar dados', icon: 'importar' },
        ],
      },
    ];

    const sidebarNav = document.getElementById('sidebar-nav');
    sidebarNav.innerHTML = groups
      .map(
        (g) => `
        <div>
          <p class="hm-nav-group-label">${escapeHtml(g.label)}</p>
          <div class="hm-nav-list">
            ${g.items
              .map((item) => {
                const active = isNavSectionActive(item.id);
                return `
                  <button type="button" class="hm-nav-btn" data-nav="${item.id}" ${active ? 'aria-current="page"' : ''}>
                    ${iconSvg(item.icon, 18)}
                    <span>${escapeHtml(item.label)}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      )
      .join('');

    const bottomNav = document.getElementById('bottom-nav');
    const mobileActiveMore = ['aquisicoes', 'aquisicao-nova', 'aquisicao-detalhe', 'trocas', 'troca-nova', 'importar'].includes(state.route);
    bottomNav.innerHTML = `
      <div class="hm-bottom-nav-grid">
        <button type="button" class="hm-bnav-btn" data-nav="dashboard" ${isNavSectionActive('dashboard') ? 'aria-current="page"' : ''}>
          ${iconSvg('dashboard', 20)}
          <span>Painel</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-nav="estoque" ${isNavSectionActive('estoque') ? 'aria-current="page"' : ''}>
          ${iconSvg('estoque', 20)}
          <span>Estoque</span>
        </button>
        <button type="button" class="hm-bnav-btn hm-bnav-btn-cta" data-open-new-op aria-label="Nova operação">
          ${iconSvg('plus', 20)}
          <span>Nova</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-nav="vendas" ${isNavSectionActive('vendas') ? 'aria-current="page"' : ''}>
          ${iconSvg('vendas', 20)}
          <span>Negócios</span>
        </button>
        <button type="button" class="hm-bnav-btn" data-open-more ${mobileActiveMore ? 'aria-current="page"' : ''}>
          ${iconSvg('more', 20)}
          <span>Mais</span>
        </button>
      </div>
    `;

    const metaByRoute = {
      dashboard: ['Dashboard e inteligência comercial', 'Indicadores ilustrativos · lucro, caixa, rankings e aquisições'],
      aquisicoes: ['Aquisições e lotes', 'Compras de PC, kit, lote e avulso com alocação de custos'],
      'aquisicao-nova': ['Nova aquisição', 'Cadastro guiado em 3 etapas com revisão antes de confirmar'],
      'aquisicao-detalhe': ['Detalhe da aquisição', 'Recuperação de caixa, lucro realizado, itens e histórico'],
      estoque: ['Estoque', 'Busca, filtros, status textuais, origem e histórico por unidade'],
      'item-detalhe': ['Detalhe do item', 'Origem, custos, inspeção, manutenção e histórico de preços'],
      vendas: ['Vendas e reservas', 'Competência, caixa, recebíveis e sinais separados'],
      'venda-nova': ['Nova venda ou reserva', 'Revisão de valores, pagamento efetivo e recebível'],
      trocas: ['Trocas e rastreabilidade', 'Troca 1:1 confirmada e troca múltipla (D-07 pendente)'],
      'troca-nova': ['Nova troca', 'Entregues, recebidos, volta e conferência atômica'],
      importar: ['Importar dados (XLSX/CSV)', 'Preparação segura, prévia editável e confirmação seletiva'],
    };
    const [title, sub] = metaByRoute[state.route] || metaByRoute.dashboard;
    document.getElementById('topbar-title').textContent = title;
    document.getElementById('topbar-subtitle').textContent = sub;

    const demoPill = document.getElementById('demo-pill');
    if (demoPill) {
      if (state.uiState === 'normal') demoPill.textContent = 'Protótipo · Exemplos';
      else if (state.uiState === 'empty') demoPill.textContent = 'Simulação: Vazio';
      else if (state.uiState === 'loading') demoPill.textContent = 'Simulação: Carregando';
      else demoPill.textContent = 'Simulação: Erro';
    }

    document.querySelectorAll('[data-ui-state-select]').forEach((el) => {
      if (el.value !== state.uiState) el.value = state.uiState;
    });
  }

  function renderSimulatedState(screenTitle, primaryActionLabel, primaryActionRoute) {
    if (state.uiState === 'loading') {
      return `
        <div class="hm-container" aria-busy="true" aria-live="polite">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Carregando dados da empresa…</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-reset-ui-state>Voltar ao estado normal</button>
          </div>
          <div class="hm-kpi-grid">
            ${[1, 2, 3, 4]
              .map(
                () => `
              <div class="hm-kpi-card">
                <div class="hm-skeleton-line" style="width:55%"></div>
                <div class="hm-skeleton-line" style="width:80%;height:26px;margin-top:0.35rem"></div>
                <div class="hm-skeleton-line" style="width:70%;margin-top:0.25rem"></div>
              </div>
            `
              )
              .join('')}
          </div>
          <div class="hm-panel">
            <div class="hm-skeleton-line" style="width:35%;height:18px"></div>
            <div class="hm-skeleton-line" style="width:100%;margin-top:0.85rem"></div>
            <div class="hm-skeleton-line" style="width:92%;margin-top:0.6rem"></div>
            <div class="hm-skeleton-line" style="width:84%;margin-top:0.6rem"></div>
          </div>
        </div>
      `;
    }

    if (state.uiState === 'empty') {
      return `
        <div class="hm-container">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Demonstração do estado vazio com ação clara para iniciar a operação.</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-reset-ui-state>Voltar aos exemplos</button>
          </div>
          <section class="hm-state-box" aria-labelledby="titulo-vazio">
            ${badgeHtml('Nenhum registro encontrado', 'neutral', '○')}
            <h2 id="titulo-vazio" class="hm-section-title">Ainda não há dados registrados em ${escapeHtml(screenTitle.toLowerCase())}</h2>
            <p class="hm-page-desc">Comece registrando uma operação nova ou importe o histórico de planilhas XLSX/CSV para consultar indicadores e rastreabilidade.</p>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-primary" data-nav-recover="${escapeHtml(primaryActionRoute)}">${escapeHtml(primaryActionLabel)}</button>
              <button type="button" class="hm-btn hm-btn-subtle" data-nav-recover="importar">Importar planilha</button>
              <button type="button" class="hm-btn hm-btn-ghost" data-reset-ui-state>Restaurar dados de exemplo</button>
            </div>
          </section>
        </div>
      `;
    }

    if (state.uiState === 'error') {
      return `
        <div class="hm-container">
          <div class="hm-page-head">
            <div>
              <h1 class="hm-page-title">${escapeHtml(screenTitle)}</h1>
              <p class="hm-page-desc">Demonstração de falha de conexão com recuperação explícita e preservação de entradas.</p>
            </div>
          </div>
          <section class="hm-state-box" role="alert" aria-labelledby="titulo-erro">
            ${badgeHtml('Falha de comunicação', 'loss', '×')}
            <h2 id="titulo-erro" class="hm-section-title">Não foi possível carregar ${escapeHtml(screenTitle.toLowerCase())}</h2>
            <p class="hm-page-desc">A consulta expirou antes de receber resposta do servidor. Nenhum dado local foi perdido e nenhuma operação financeira foi gravada parcialmente.</p>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-primary" data-retry-recovery>Tentar novamente</button>
              <button type="button" class="hm-btn hm-btn-subtle" data-open-decisions>Ver regras de segurança</button>
            </div>
          </section>
        </div>
      `;
    }

    return null;
  }

  // =========================================================================
  // HELPERS DE RECORTE DO DASHBOARD (P1-3: coerência entre período/origem/categoria)
  // =========================================================================
  function calcMedian(sortedNums) {
    if (!sortedNums.length) return null;
    const mid = Math.floor(sortedNums.length / 2);
    return sortedNums.length % 2 === 1 ? sortedNums[mid] : (sortedNums[mid - 1] + sortedNums[mid]) / 2;
  }

  function computeDashboardSlice(periodKey, sourceKey, categoryKey) {
    const periodInfo = PERIOD_META[periodKey] || PERIOD_META['dez-2026'];
    const allowedMonths = new Set(periodInfo.months);
    const matchOrigin = (op) => sourceKey === 'consolidado' || op.origin === sourceKey;
    const matchCategory = (op) => categoryKey === 'Todas' || op.category === categoryKey;

    const allInSourceAndCat = DATA.dashboard.sampleOperations.filter((op) => matchOrigin(op) && matchCategory(op));
    const sliceOps = allInSourceAndCat.filter((op) => allowedMonths.has(op.month));
    const eligibleOps = sliceOps.filter((op) => op.costCents !== null);
    const excludedCostOps = sliceOps.filter((op) => op.costCents === null);

    const eligibleUnits = eligibleOps.reduce((s, o) => s + o.units, 0);
    const excludedCostUnits = excludedCostOps.reduce((s, o) => s + o.units, 0);
    const revenueNetCents = eligibleOps.length > 0 ? eligibleOps.reduce((s, o) => s + o.revenueNetCents, 0) : null;
    const totalCostCents = eligibleOps.length > 0 ? eligibleOps.reduce((s, o) => s + o.costCents, 0) : null;
    const profitCents = revenueNetCents !== null && totalCostCents !== null ? revenueNetCents - totalCostCents : null;
    const marginPct = revenueNetCents && revenueNetCents > 0 && profitCents !== null ? (profitCents / revenueNetCents) * 100 : null;
    const roiPct = totalCostCents && totalCostCents > 0 && profitCents !== null ? (profitCents / totalCostCents) * 100 : null;

    // Despesas gerais somente para escopo global de categorias
    let generalExpensesCents = null;
    let afterGeneralExpensesCents = null;
    if (categoryKey === 'Todas' && eligibleOps.length > 0) {
      const coveredMonths = [...new Set(eligibleOps.map((o) => o.month))];
      generalExpensesCents = coveredMonths.reduce((s, m) => s + (DATA.dashboard.generalExpensesByMonth[m] || 0), 0);
      afterGeneralExpensesCents = profitCents - generalExpensesCents;
    }

    // Giro: somente operações com datas exatas (app); legado fica excluído explicitamente
    const turnoverDaysAll = [];
    let legacyExcludedFromTurnover = 0;
    sliceOps.forEach((op) => {
      if (Array.isArray(op.turnoverDays) && op.turnoverDays.length > 0) {
        turnoverDaysAll.push(...op.turnoverDays);
      } else {
        legacyExcludedFromTurnover += op.units;
      }
    });
    turnoverDaysAll.sort((a, b) => a - b);
    const medianDays = calcMedian(turnoverDaysAll);
    const avgDays =
      turnoverDaysAll.length > 0
        ? turnoverDaysAll.reduce((a, b) => a + b, 0) / turnoverDaysAll.length
        : null;

    const turnoverText =
      turnoverDaysAll.length > 0
        ? `Mediana ${String(medianDays).replace('.', ',')} d · Média ${avgDays.toFixed(1).replace('.', ',')} d`
        : 'Indisponível';
    const turnoverSample =
      turnoverDaysAll.length > 0
        ? `Amostra: ${turnoverDaysAll.length} item(ns) com datas exatas${legacyExcludedFromTurnover > 0 ? ` · ${legacyExcludedFromTurnover} legado(s) excluído(s)` : ''}`
        : sourceKey === 'legado'
          ? 'Registros legados sem data exata de entrada/saída não entram no giro (RF-10/11).'
          : 'Sem itens com entrada e saída exatas neste recorte.';

    // Melhor mês histórico FECHADO dentro da origem + categoria selecionadas
    const closedByMonth = new Map();
    DATA.dashboard.monthsCatalog.forEach((m) => {
      if (m.state !== 'fechado') return;
      const monthOps = allInSourceAndCat.filter((o) => o.month === m.key && o.costCents !== null);
      if (monthOps.length > 0) {
        const p = monthOps.reduce((s, o) => s + (o.revenueNetCents - o.costCents), 0);
        closedByMonth.set(m.key, { label: m.label, profitCents: p, origin: m.originHint });
      }
    });
    let bestClosed = null;
    let bestTiedMonths = [];
    closedByMonth.forEach((entry) => {
      if (!bestClosed || entry.profitCents > bestClosed.profitCents) {
        bestClosed = entry;
        bestTiedMonths = [entry.label];
      } else if (entry.profitCents === bestClosed.profitCents) {
        bestTiedMonths.push(entry.label);
      }
    });

    // Série mensal coerente com origem + categoria
    const monthlySeries = DATA.dashboard.monthsCatalog
      .filter((m) => {
        if (sourceKey === 'app') return m.originHint === 'app';
        if (sourceKey === 'legado') return m.originHint === 'legado';
        return true;
      })
      .map((m) => {
        if (m.state === 'lacuna') {
          return { month: m.label, key: m.key, stateLabel: 'Sem registros (lacuna ≠ zero)', profitCents: null, inSelectedPeriod: allowedMonths.has(m.key), isBest: false, isPartial: false };
        }
        const mOps = allInSourceAndCat.filter((o) => o.month === m.key && o.costCents !== null);
        const p = mOps.length > 0 ? mOps.reduce((s, o) => s + (o.revenueNetCents - o.costCents), 0) : null;
        const isBest = Boolean(bestClosed && m.state === 'fechado' && p !== null && p === bestClosed.profitCents);
        const stateLabel =
          p === null
            ? 'Sem vendas elegíveis na categoria'
            : `${m.originHint === 'app' ? 'App' : 'Legado'} · ${m.state === 'parcial' ? 'Parcial (11/12)' : isBest ? 'Fechado · Melhor mês' : 'Fechado'}`;
        return {
          month: m.label,
          key: m.key,
          stateLabel,
          profitCents: p,
          inSelectedPeriod: allowedMonths.has(m.key),
          isBest,
          isPartial: m.state === 'parcial',
        };
      });

    // Estoque físico coerente com a categoria (indisponível no legado)
    const matchingStock = state.inventory.filter((it) => it.physicalInStock && (categoryKey === 'Todas' || it.category === categoryKey));
    const stockKnownCostItems = matchingStock.filter((it) => it.costCents !== null);
    const stockPendingCostCount = matchingStock.length - stockKnownCostItems.length;
    const stockCostCents = sourceKey === 'legado' ? null : stockKnownCostItems.reduce((s, it) => s + it.costCents, 0);
    const stockAnnouncedCents = sourceKey === 'legado' ? null : matchingStock.reduce((s, it) => s + (it.announcedPriceCents || 0), 0);
    const stockEstimatedCents = sourceKey === 'legado' ? null : matchingStock.reduce((s, it) => s + (it.estimatedLiquidationCents || 0), 0);

    // Rankings coerentes com período + origem + categoria
    const groupMap = new Map();
    sliceOps.forEach((op) => {
      const existing = groupMap.get(op.category) || {
        category: op.category,
        group: op.group,
        unitsSold: 0,
        eligibleCostUnits: 0,
        excludedCostUnits: 0,
        tradesExcluded: 0,
        revenueNetCents: 0,
        costCents: 0,
        days: [],
      };
      existing.unitsSold += op.units;
      existing.tradesExcluded += op.tradesExcluded || 0;
      if (op.costCents !== null) {
        existing.eligibleCostUnits += op.units;
        existing.revenueNetCents += op.revenueNetCents;
        existing.costCents += op.costCents;
      } else {
        existing.excludedCostUnits += op.units;
      }
      if (Array.isArray(op.turnoverDays)) {
        existing.days.push(...op.turnoverDays);
      }
      groupMap.set(op.category, existing);
    });

    const rankings = [...groupMap.values()].map((g) => {
      g.days.sort((a, b) => a - b);
      const hasProfit = g.eligibleCostUnits > 0;
      const totalProfitCents = hasProfit ? g.revenueNetCents - g.costCents : null;
      const unitProfitCents = hasProfit ? Math.round(totalProfitCents / g.eligibleCostUnits) : null;
      const gMargin = hasProfit && g.revenueNetCents > 0 ? (totalProfitCents / g.revenueNetCents) * 100 : null;
      const gRoi = hasProfit && g.costCents > 0 ? (totalProfitCents / g.costCents) * 100 : null;
      const cohort = DATA.dashboard.sellThroughCohorts[g.category] || { pct: null, note: 'Coorte indisponível' };
      const sellThroughPct = sourceKey === 'legado' ? null : cohort.pct;
      const sellThroughNote = sourceKey === 'legado' ? 'Indisponível no histórico legado sem estoque inicial da coorte' : cohort.note;

      return {
        group: g.group,
        category: g.category,
        unitsSold: g.unitsSold,
        eligibleCostUnits: g.eligibleCostUnits,
        excludedCostUnits: g.excludedCostUnits,
        tradesExcluded: g.tradesExcluded,
        medianDays: calcMedian(g.days),
        avgDays: g.days.length ? g.days.reduce((a, b) => a + b, 0) / g.days.length : null,
        totalProfitCents,
        unitProfitCents,
        marginPct: gMargin,
        roiPct: gRoi,
        sellThroughPct,
        sellThroughNote,
        sampleOk: g.unitsSold >= 3,
      };
    });

    const comparableEmpty = eligibleOps.length === 0;
    let emptyReason = '';
    if (comparableEmpty) {
      if (sourceKey === 'legado' && (periodKey === 'nov-2026' || periodKey === 'dez-2026')) {
        emptyReason = `Sem registros do Histórico legado em ${periodInfo.label}: o corte operacional foi em ${DATA.meta.dataCorteMigracao} (a partir de Nov/2026 os registros pertencem às Operações do aplicativo).`;
      } else if (categoryKey !== 'Todas') {
        emptyReason = `Nenhuma venda concluída com custo completo para ${categoryKey} em ${periodInfo.label} (${SOURCE_LABELS[sourceKey]}).`;
      } else {
        emptyReason = `Sem operações comparáveis em ${periodInfo.label} para ${SOURCE_LABELS[sourceKey]}.`;
      }
    }

    const periodStatusBadge =
      comparableEmpty
        ? { label: 'Sem comparáveis', tone: 'attention' }
        : periodInfo.isPartial
          ? { label: 'Inclui mês parcial', tone: 'attention' }
          : { label: 'Fechado', tone: 'gain' };

    const coverageText =
      `Recorte: ${periodInfo.label} · ${SOURCE_LABELS[sourceKey]} · Categoria: ${categoryKey} · ` +
      `${eligibleUnits} un. elegíveis${excludedCostUnits > 0 ? ` · ${excludedCostUnits} excluída(s) por custo/D-07 pendente` : ''}` +
      `${sourceKey === 'consolidado' ? ` · Corte ${DATA.meta.dataCorteMigracao} sem sobreposição` : ''}`;

    return {
      periodInfo,
      sourceLabel: SOURCE_LABELS[sourceKey],
      categoryKey,
      comparableEmpty,
      emptyReason,
      periodStatusBadge,
      coverageText,
      eligibleUnits,
      excludedCostUnits,
      profitCents,
      revenueNetCents,
      totalCostCents,
      marginPct,
      roiPct,
      generalExpensesCents,
      afterGeneralExpensesCents,
      turnoverText,
      turnoverSample,
      bestClosed,
      bestTiedMonths,
      monthlySeries,
      rankings,
      stockCostCents,
      stockAnnouncedCents,
      stockEstimatedCents,
      stockPendingCostCount,
      matchingStock,
      cashRealCents: sourceKey === 'legado' ? null : DATA.dashboard.companyCashPosition.cashRealCents,
      receivablesCents: sourceKey === 'legado' ? null : DATA.dashboard.companyCashPosition.receivablesCents,
      payablesCents: sourceKey === 'legado' ? null : DATA.dashboard.companyCashPosition.payablesCents,
      depositsCents: sourceKey === 'legado' ? null : DATA.dashboard.companyCashPosition.depositsCents,
    };
  }

  // =========================================================================
  // HELPERS DE VOLTA EM TROCAS (P1-2: pendente, paga, recebida)
  // =========================================================================
  function describeTradeBoot(trade) {
    const dir = trade.bootDirection || 'nenhuma';
    const cents = dir === 'nenhuma' ? 0 : trade.bootCents || 0;
    const status = dir === 'nenhuma' || cents === 0 ? 'nenhuma' : trade.bootStatus || 'liquidada';

    if (status === 'nenhuma' || cents === 0) {
      return {
        cashLabel: 'R$ 0,00',
        cashToneClass: '',
        cashHint: 'Troca sem volta em dinheiro.',
        pendingLabel: 'R$ 0,00',
        pendingHint: 'Sem saldo monetário pendente.',
        summaryLine: 'Sem volta em dinheiro (R$ 0,00).',
        reconciliationRecvAdd: 0,
        reconciliationDelivAdd: 0,
      };
    }

    if (status === 'pendente') {
      const isRecv = dir === 'recebida';
      const due = trade.bootDueDate ? formatDateBr(trade.bootDueDate) : 'a definir';
      return {
        cashLabel: 'R$ 0,00',
        cashToneClass: 'hm-kpi-value-attention',
        cashHint: 'Volta pendente: nenhuma movimentação de caixa até a liquidação efetiva (D-07/D-22).',
        pendingLabel: `${isRecv ? 'A receber' : 'A pagar'}: ${formatBRL(cents)}`,
        pendingHint: isRecv
          ? `Previsão: ${due} · Não abate recuperação de caixa enquanto não recebida.`
          : `Previsão: ${due} · Obrigação em aberto até o pagamento efetivo.`,
        summaryLine: `Volta ${isRecv ? 'a receber' : 'a pagar'} (pendente): ${formatBRL(cents)} · Sem efeito no caixa ainda (previsão ${due}).`,
        reconciliationRecvAdd: isRecv ? cents : 0,
        reconciliationDelivAdd: isRecv ? 0 : cents,
      };
    }

    // Liquidada exige data efetiva válida (D-22); nunca grava caixa com data vazia ou “Não informada”
    if (!isValidDateString(trade.bootCashDate)) {
      const isRecv = dir === 'recebida';
      return {
        cashLabel: 'R$ 0,00',
        cashToneClass: 'hm-kpi-value-loss',
        cashHint: 'Data efetiva ausente: informe a data da liquidação ou mantenha a volta como pendente (sem movimento no caixa · D-22).',
        pendingLabel: `${isRecv ? 'A receber' : 'A pagar'} (data obrigatória): ${formatBRL(cents)}`,
        pendingHint: 'Nenhum lançamento efetivo no caixa é permitido sem data válida.',
        summaryLine: `Volta ${isRecv ? 'recebida' : 'paga'} sem data efetiva — informe a data ou altere para pendente.`,
        reconciliationRecvAdd: isRecv ? cents : 0,
        reconciliationDelivAdd: isRecv ? 0 : cents,
      };
    }

    const cashDate = formatDateBr(trade.bootCashDate);
    if (dir === 'recebida') {
      return {
        cashLabel: `+${formatBRL(cents)}`,
        cashToneClass: 'hm-kpi-value-gain',
        cashHint: `Entrada efetiva no caixa em ${cashDate}. O valor integral da troca não entra no caixa.`,
        pendingLabel: 'R$ 0,00 (liquidada)',
        pendingHint: `Recebida integralmente em ${cashDate}.`,
        summaryLine: `Volta recebida (liquidada): +${formatBRL(cents)} no caixa em ${cashDate}.`,
        reconciliationRecvAdd: cents,
        reconciliationDelivAdd: 0,
      };
    }
    return {
      cashLabel: `-${formatBRL(cents)}`,
      cashToneClass: 'hm-kpi-value-loss',
      cashHint: `Saída efetiva de caixa em ${cashDate} (volta paga).`,
      pendingLabel: 'R$ 0,00 (liquidada)',
      pendingHint: `Paga integralmente em ${cashDate}.`,
      summaryLine: `Volta paga (liquidada): -${formatBRL(cents)} no caixa em ${cashDate}.`,
      reconciliationRecvAdd: 0,
      reconciliationDelivAdd: cents,
    };
  }

  function isValidDateString(value) {
    if (!value) return false;
    const str = String(value).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(str) || /^\d{2}\/\d{2}\/\d{4}$/.test(str);
  }

  function isTradeBootDateMissing(w) {
    const bootCents = w.bootDirection === 'nenhuma' ? 0 : parseReaisToCents(w.bootReais) || 0;
    return w.bootDirection !== 'nenhuma' && bootCents > 0 && w.bootStatus === 'liquidada' && !isValidDateString(w.bootDate);
  }

  // =========================================================================
  // HELPERS DE IMPORTAÇÃO (P1-1 + elegibilidade RF-10.4 / CA-26/27/28/31)
  // =========================================================================
  function getCompatibleImportFiles(mode = state.importMode) {
    return DATA.importSample.files.filter((f) => f.mode === mode);
  }

  function getActiveImportFiles(mode = state.importMode) {
    const selectedSet = new Set(state.importSelectedFiles);
    return getCompatibleImportFiles(mode).filter((f) => selectedSet.has(f.id));
  }

  function getActiveImportRows(mode = state.importMode) {
    const activeIds = new Set(getActiveImportFiles(mode).map((f) => f.id));
    return state.importRows.filter((r) => r.mode === mode && activeIds.has(r.fileId));
  }

  function getActivePatrimonySnapshots() {
    const activeIds = new Set(getActiveImportFiles('patrimonio').map((f) => f.id));
    return state.patrimonySnapshots.filter((p) => activeIds.has(p.fileId));
  }

  function getRowEffectKind(row) {
    if ((row.isSimilarConflict && row.conflictAction === 'vincular') || Boolean(row.linkedTargetId)) {
      return 'link';
    }
    return 'new';
  }

  function getImportLinkTargetOptions() {
    const openAcqs = state.acquisitions
      .filter((a) => a.closingDays === null)
      .map((a) => ({ id: a.id, label: `${a.id} · ${a.title}` }));
    const existingSales = state.sales.map((s) => ({ id: s.id, label: `${s.id} · ${s.title}` }));
    return [...openAcqs, ...existingSales];
  }

  function isRowSelectableForImport(row) {
    if (row.committedBatchId) return false;
    if (row.issueType === 'duplicate_exact') return false;
    if (row.classification === 'Ignorado' || row.classification === 'Ignorado (conflito)') return false;
    if (row.isSimilarConflict && row.conflictAction === 'pendente') return false;

    // Vínculo explícito a registro existente ou aquisição aberta (não gera nova venda fechada)
    if (getRowEffectKind(row) === 'link') {
      return Boolean(row.linkedTargetId);
    }

    // Estoque inicial (CA-31): permite custo/data desconhecidos quando a unidade e quantidade são válidas
    if (row.mode === 'estoque') {
      if (row.quantity === null || row.quantity < 1) return false;
      if (row.unitCostCents === 0 && !row.zeroCostConfirmed) return false;
      return true;
    }

    // Venda histórica (RF-10.4 / CA-26): exige classificação de venda, campos preenchidos, divergência resolvida e zero confirmado
    const isSaleClass =
      row.classification === 'Venda histórica' || row.classification === 'Venda histórica (ocorrência distinta)';
    if (!isSaleClass) return false;
    if (row.quantity === null || row.quantity < 1) return false;
    if (row.unitCostCents === null) return false;
    if (row.unitCostCents === 0 && !row.zeroCostConfirmed) return false;
    if (row.issueType === 'divergence' && !row.divergenceResolved) return false;
    return true;
  }

  // =========================================================================
  // JORNADA 5 · DASHBOARD E INTELIGÊNCIA COMERCIAL
  // =========================================================================
  function renderDashboard() {
    const simulated = renderSimulatedState('Dashboard e inteligência comercial', 'Registrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const slice = computeDashboardSlice(state.dashPeriod, state.dashSource, state.dashCategory);

    const tabsHtml = `
      <div class="hm-tabs" role="tablist" aria-label="Visões do dashboard">
        <button type="button" role="tab" class="hm-tab" data-dash-tab="geral" aria-selected="${state.dashTab === 'geral'}">Visão geral</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="rankings" aria-selected="${state.dashTab === 'rankings'}">Rankings de produtos</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="aquisicoes" aria-selected="${state.dashTab === 'aquisicoes'}">Desempenho de aquisições</button>
        <button type="button" role="tab" class="hm-tab" data-dash-tab="patrimonio" aria-selected="${state.dashTab === 'patrimonio'}">Evolução patrimonial</button>
      </div>
    `;

    const filtersHtml = `
      <section class="hm-panel" aria-label="Filtros do dashboard">
        <div class="hm-filter-bar">
          <div class="hm-field">
            <label class="hm-label" for="dash-period">Período</label>
            <select id="dash-period" class="hm-select" data-dash-filter="period">
              ${Object.entries(PERIOD_META)
                .map(([k, v]) => `<option value="${k}" ${state.dashPeriod === k ? 'selected' : ''}>${escapeHtml(v.label)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="dash-source">Origem dos dados</label>
            <select id="dash-source" class="hm-select" data-dash-filter="source">
              ${Object.entries(SOURCE_LABELS)
                .map(([k, v]) => `<option value="${k}" ${state.dashSource === k ? 'selected' : ''}>${escapeHtml(v)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="hm-field">
            <label class="hm-label" for="dash-cat">Categoria</label>
            <select id="dash-cat" class="hm-select" data-dash-filter="category">
              ${['Todas', 'GPU', 'CPU', 'Fonte', 'SSD / RAM', 'Placa-mãe']
                .map((c) => `<option value="${c}" ${state.dashCategory === c ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </div>
        </div>
        <div class="hm-actions-row" style="margin-top:0.7rem">
          ${badgeHtml(slice.sourceLabel, 'action', '●')}
          <span class="hm-hint">${escapeHtml(slice.coverageText)}</span>
        </div>
      </section>
    `;

    let tabBody = '';

    if (state.dashTab === 'geral') {
      const agedItems = slice.matchingStock.filter((it) => it.ageDays >= 16);
      const maxProfit = Math.max(...slice.monthlySeries.map((m) => Math.max(0, m.profitCents || 0)), 1);

      tabBody = `
        ${
          slice.comparableEmpty
            ? `
          <div class="hm-callout hm-callout-attention" role="status">
            <div class="hm-callout-title">Sem dados comparáveis neste recorte</div>
            <p>${escapeHtml(slice.emptyReason)} Os indicadores permanecem como “Indisponível” em vez de reutilizar números de outro período ou inventar zero.</p>
          </div>
        `
            : ''
        }

        <section aria-label="Indicadores decisórios">
          <div class="hm-kpi-grid">
            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-drill="vendas">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Lucro gerencial realizado</span>
                ${badgeHtml(slice.periodStatusBadge.label, slice.periodStatusBadge.tone, statusSymbol(slice.periodStatusBadge.tone))}
              </div>
              <span class="hm-kpi-value ${slice.profitCents !== null ? (slice.profitCents < 0 ? 'hm-kpi-value-loss' : 'hm-kpi-value-gain') : ''}">${formatBRL(slice.profitCents)}</span>
              <span class="hm-kpi-foot">${escapeHtml(slice.periodInfo.label)} · Competência (não é caixa)</span>
              <span class="hm-kpi-foot">${
                state.dashCategory === 'Todas'
                  ? `Após despesas gerais (D-19): ${formatBRL(slice.afterGeneralExpensesCents)}`
                  : 'Despesas gerais ficam no consolidado geral (D-19).'
              }</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-tab-jump="aquisicoes">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Melhor mês histórico</span>
                ${badgeHtml(slice.bestClosed ? 'Fechados' : 'Indisponível', slice.bestClosed ? 'gain' : 'attention', slice.bestClosed ? '✓' : '!')}
              </div>
              <span class="hm-kpi-value">${slice.bestClosed ? formatBRL(slice.bestClosed.profitCents) : 'Indisponível'}</span>
              <span class="hm-kpi-foot">${
                slice.bestClosed
                  ? `${escapeHtml(slice.bestTiedMonths.join(' / '))} · ${escapeHtml(slice.sourceLabel)} · ${escapeHtml(state.dashCategory)}`
                  : 'Nenhum mês fechado comparável para este recorte.'
              }</span>
              <span class="hm-kpi-foot">Apenas meses fechados entram no recorde (empates listados).</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-tab-jump="rankings">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Faturamento, margem e ROI</span>
                ${badgeHtml(slice.comparableEmpty ? 'Indisponível' : 'Ilustrativo', slice.comparableEmpty ? 'attention' : 'neutral', slice.comparableEmpty ? '!' : '○')}
              </div>
              <span class="hm-kpi-value">${formatBRL(slice.revenueNetCents)}</span>
              <span class="hm-kpi-foot">Margem ponderada: ${formatPct(slice.marginPct)}</span>
              <span class="hm-kpi-foot">ROI sobre custo: ${formatPct(slice.roiPct)}</span>
            </button>

            <button type="button" class="hm-kpi-card hm-kpi-card-clickable" data-dash-drill="estoque">
              <div class="hm-kpi-head">
                <span class="hm-kpi-label">Giro de saída</span>
                ${badgeHtml(slice.turnoverText === 'Indisponível' ? 'Sem datas' : 'Amostra real', slice.turnoverText === 'Indisponível' ? 'attention' : 'action', slice.turnoverText === 'Indisponível' ? '!' : '●')}
              </div>
              <span class="hm-kpi-value">${escapeHtml(slice.turnoverText)}</span>
              <span class="hm-kpi-foot">${escapeHtml(slice.turnoverSample)}</span>
            </button>
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="sec-caixa-separado">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-caixa-separado" class="hm-section-title">Caixa, recebíveis, sinais e capital em estoque (separados do lucro)</h2>
              <p class="hm-section-meta">${
                state.dashCategory === 'Todas'
                  ? 'Competência das vendas não se mistura com entradas efetivas de caixa nem com sinais devolvíveis.'
                  : `Estoque filtrado para ${escapeHtml(state.dashCategory)}. Caixa, recebíveis e sinais permanecem no escopo geral da empresa.`
              }</p>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-dash-drill="vendas">Abrir vendas com este recorte</button>
          </div>

          <div class="hm-kpi-grid">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Caixa real (escopo geral)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(slice.cashRealCents)}</p>
              <p class="hm-hint">${slice.cashRealCents === null ? 'Planilhas legadas não comprovam caixa (RF-10).' : 'Inclui recebimentos e voltas efetivamente liquidados.'}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Recebíveis e sinais (escopo geral)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(slice.receivablesCents)}</p>
              <p class="hm-hint">Sinais de reservas ativas (não é lucro): ${formatBRL(slice.depositsCents)} · Obrigações a pagar: ${formatBRL(slice.payablesCents)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Estoque a custo (${escapeHtml(state.dashCategory)})</p>
              <p class="hm-kpi-value hm-num">${formatBRL(slice.stockCostCents)}</p>
              <p class="hm-hint">${
                state.dashSource === 'legado'
                  ? 'Histórico legado não equivale ao estoque físico ativo.'
                  : `${slice.stockPendingCostCount} item(ns) com custo pendente/desconhecido ficam fora da soma.`
              }</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Anunciado vs liquidação (${escapeHtml(state.dashCategory)})</p>
              <p class="hm-kpi-value hm-num">${formatBRL(slice.stockEstimatedCents)}</p>
              <p class="hm-hint">Preço anunciado: ${formatBRL(slice.stockAnnouncedCents)} · Não é receita nem patrimônio duplicado.</p>
            </div>
          </div>
        </section>

        <div class="hm-two-col">
          <section class="hm-panel" aria-labelledby="sec-evolucao-mensal">
            <div class="hm-section-head">
              <div>
                <h2 id="sec-evolucao-mensal" class="hm-section-title">Histórico mensal (${escapeHtml(slice.sourceLabel)} · ${escapeHtml(state.dashCategory)})</h2>
                <p class="hm-section-meta">Meses no período selecionado aparecem destacados; lacunas ficam distintas de zero.</p>
              </div>
            </div>
            <div class="hm-bar-chart" role="list" aria-label="Lucro realizado por mês">
              ${slice.monthlySeries
                .map((m) => {
                  const pct = m.profitCents && m.profitCents > 0 ? Math.max(8, Math.round((m.profitCents / maxProfit) * 100)) : 0;
                  const fillClass =
                    m.profitCents !== null && m.profitCents < 0
                      ? 'hm-bar-fill-loss'
                      : m.isBest
                        ? 'hm-bar-fill-gain'
                        : m.isPartial
                          ? 'hm-bar-fill-attention'
                          : '';
                  return `
                    <div class="hm-bar-row" role="listitem" style="${m.inSelectedPeriod ? '' : 'opacity:0.65'}">
                      <strong>${escapeHtml(m.month)}</strong>
                      <div class="hm-min-w-0">
                        <div class="hm-bar-track" aria-hidden="true">
                          <div class="hm-bar-fill ${fillClass}" style="width:${pct}%"></div>
                        </div>
                        <span class="hm-hint">${escapeHtml(m.stateLabel)}${m.inSelectedPeriod ? ' · no período' : ''}</span>
                      </div>
                      <span class="hm-num" style="font-weight:700;color:${m.profitCents !== null && m.profitCents < 0 ? 'var(--hm-loss)' : 'var(--hm-text)'}">${formatBRL(m.profitCents)}</span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>

          <section class="hm-panel" aria-labelledby="sec-alertas-estoque">
            <div class="hm-section-head">
              <div>
                <h2 id="sec-alertas-estoque" class="hm-section-title">Atenção no estoque (${escapeHtml(state.dashCategory)} · D-08)</h2>
                <p class="hm-section-meta">16–30 d Atenção · 31–45 d Parado · 46+ d Crítico</p>
              </div>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-dash-drill="estoque">Ver estoque filtrado</button>
            </div>
            ${
              agedItems.length === 0
                ? `<p class="hm-hint">Nenhum item físico acima de 15 dias na categoria ${escapeHtml(state.dashCategory)}.</p>`
                : `
              <div class="hm-mobile-cards" style="display:flex">
                ${agedItems
                  .slice(0, 4)
                  .map((item) => {
                    const tone = item.ageDays >= 46 ? 'loss' : item.ageDays >= 31 ? 'attention' : 'action';
                    return `
                      <div class="hm-panel-subtle">
                        <div class="hm-record-head">
                          <strong class="hm-record-title">${escapeHtml(item.model)}</strong>
                          ${badgeHtml(`${item.ageDays} dias · ${item.ageTier.split(' ')[0]}`, tone, statusSymbol(tone))}
                        </div>
                        <p class="hm-hint" style="margin-top:0.25rem">
                          Situação: ${escapeHtml(item.status)} · Custo: ${formatBRL(item.costCents)} · Estimativa: ${formatBRL(item.estimatedLiquidationCents)}
                        </p>
                        <div class="hm-actions-row" style="margin-top:0.45rem">
                          <button type="button" class="hm-link-btn" data-open-item="${escapeHtml(item.id)}">Abrir detalhe do item</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
            }
          </section>
        </div>

        <section class="hm-panel" aria-labelledby="sec-atalhos-rapidos">
          <div class="hm-section-head">
            <h2 id="sec-atalhos-rapidos" class="hm-section-title">Atalhos operacionais</h2>
            <span class="hm-section-meta">Todos os botões levam a fluxos navegáveis ou indicam etapa futura</span>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="venda">Nova venda</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="reserva">Nova reserva</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="troca-nova">Nova troca</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="importar">Importar planilha</button>
            <button type="button" class="hm-btn hm-btn-ghost" data-future-feature="Exportação CSV de relatórios" data-future-stage="BI-04" data-future-desc="A exportação reconciliada em CSV com os filtros ativos será entregue em BI-04.">Exportar CSV (BI-04)</button>
          </div>
        </section>
      `;
    } else if (state.dashTab === 'rankings') {
      const metricLabels = {
        volume: 'Mais vendidos (volume)',
        giro: 'Giro mais rápido (menor mediana)',
        lucro_total: 'Maior lucro total',
        lucro_unitario: 'Maior lucro médio unitário',
        margem: 'Maior margem ponderada',
        roi: 'Melhor ROI sobre custo',
        sell_through: 'Maior percentual de venda (sell-through)',
        menor: 'Menor desempenho / atenção',
      };

      let list = [...slice.rankings];
      if (state.rankingMinSample) {
        list = list.filter((r) => r.unitsSold >= 3);
      }

      const sorters = {
        volume: (a, b) => b.unitsSold - a.unitsSold,
        giro: (a, b) => (a.medianDays ?? 9999) - (b.medianDays ?? 9999),
        lucro_total: (a, b) => (b.totalProfitCents ?? -9999999) - (a.totalProfitCents ?? -9999999),
        lucro_unitario: (a, b) => (b.unitProfitCents ?? -9999999) - (a.unitProfitCents ?? -9999999),
        margem: (a, b) => (b.marginPct ?? -9999) - (a.marginPct ?? -9999),
        roi: (a, b) => (b.roiPct ?? -9999) - (a.roiPct ?? -9999),
        sell_through: (a, b) => (b.sellThroughPct ?? -9999) - (a.sellThroughPct ?? -9999),
        menor: (a, b) => (a.totalProfitCents ?? 9999999) - (b.totalProfitCents ?? 9999999),
      };
      list.sort(sorters[state.rankingMetric] || sorters.volume);

      tabBody = `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Critérios de ranking e amostra mínima (Decisão D-19 pendente)</div>
          <p>Ranking reconciliado com o recorte atual (${escapeHtml(slice.periodInfo.label)} · ${escapeHtml(slice.sourceLabel)} · ${escapeHtml(state.dashCategory)}). Trocas e reservas ficam separadas de vendas comerciais; a sugestão de 3 unidades elegíveis aguarda aprovação em D-19.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-rankings">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-rankings" class="hm-section-title">Ranking: ${escapeHtml(metricLabels[state.rankingMetric])}</h2>
              <p class="hm-section-meta">Registros elegíveis exibem tamanho da amostra; cliques preservam o recorte no estoque.</p>
            </div>
          </div>

          <div class="hm-filter-bar" style="margin-bottom:0.85rem">
            <div class="hm-field">
              <label class="hm-label" for="ranking-metric">Ordenar por</label>
              <select id="ranking-metric" class="hm-select" data-ranking-metric>
                ${Object.entries(metricLabels)
                  .map(([k, v]) => `<option value="${k}" ${state.rankingMetric === k ? 'selected' : ''}>${escapeHtml(v)}</option>`)
                  .join('')}
              </select>
            </div>
            <label class="hm-check-label">
              <input type="checkbox" data-ranking-min-sample ${state.rankingMinSample ? 'checked' : ''}>
              <span>Aplicar amostra mínima sugerida (≥ 3 unidades · D-19)</span>
            </label>
          </div>

          ${
            list.length === 0
              ? `<div class="hm-panel-subtle"><p>Nenhum grupo atende ao recorte atual (${escapeHtml(slice.periodInfo.label)} · ${escapeHtml(slice.sourceLabel)} · ${escapeHtml(state.dashCategory)}${state.rankingMinSample ? ' · mín. 3 un.' : ''}). Desmarque o limiar ou amplie o período.</p></div>`
              : `
            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>Grupo / categoria</th>
                    <th class="hm-num">Vendas (amostra)</th>
                    <th class="hm-num">Giro (med./méd.)</th>
                    <th class="hm-num">Lucro total</th>
                    <th class="hm-num">Lucro unitário</th>
                    <th class="hm-num">Margem / ROI</th>
                    <th>Sell-through</th>
                    <th>Origem</th>
                  </tr>
                </thead>
                <tbody>
                  ${list
                    .map(
                      (r) => `
                    <tr>
                      <td>
                        <strong>${escapeHtml(r.group)}</strong>
                        <div class="hm-hint">
                          ${r.sampleOk ? '' : 'Amostra pequena · '}${r.excludedCostUnits > 0 ? `${r.excludedCostUnits} sem custo/D-07 · ` : ''}${r.tradesExcluded > 0 ? `${r.tradesExcluded} saída(s) em troca separada(s)` : 'Sem trocas misturadas'}
                        </div>
                      </td>
                      <td class="hm-num">${r.unitsSold} un.</td>
                      <td class="hm-num">${r.medianDays === null ? 'Indisponível' : `${String(r.medianDays).replace('.', ',')}d / ${r.avgDays.toFixed(1).replace('.', ',')}d`}</td>
                      <td class="hm-num" style="color:${r.totalProfitCents !== null && r.totalProfitCents < 0 ? 'var(--hm-loss)' : 'var(--hm-gain)'};font-weight:700">${formatBRL(r.totalProfitCents)}</td>
                      <td class="hm-num">${formatBRL(r.unitProfitCents)}</td>
                      <td class="hm-num">${formatPct(r.marginPct)} · ${formatPct(r.roiPct)}</td>
                      <td>
                        <strong>${formatPct(r.sellThroughPct)}</strong>
                        <div class="hm-hint">${escapeHtml(r.sellThroughNote)}</div>
                      </td>
                      <td><button type="button" class="hm-link-btn" data-filter-inventory-cat="${escapeHtml(r.category)}">Ver origem</button></td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>

            <div class="hm-mobile-cards">
              ${list
                .map(
                  (r) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <strong class="hm-record-title">${escapeHtml(r.group)}</strong>
                    ${r.sampleOk ? badgeHtml(`Amostra: ${r.unitsSold} un.`, 'action', '●') : badgeHtml(`Amostra pequena (${r.unitsSold})`, 'attention', '!')}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Lucro total</dt><dd class="hm-num">${formatBRL(r.totalProfitCents)}</dd></div>
                    <div><dt>Lucro unitário</dt><dd class="hm-num">${formatBRL(r.unitProfitCents)}</dd></div>
                    <div><dt>Giro (med./méd.)</dt><dd class="hm-num">${r.medianDays === null ? 'Indisponível' : `${String(r.medianDays).replace('.', ',')}d / ${r.avgDays.toFixed(1).replace('.', ',')}d`}</dd></div>
                    <div><dt>Margem / ROI</dt><dd class="hm-num">${formatPct(r.marginPct)} / ${formatPct(r.roiPct)}</dd></div>
                  </dl>
                  <p class="hm-hint">Sell-through: ${formatPct(r.sellThroughPct)} · ${escapeHtml(r.sellThroughNote)}</p>
                  <div><button type="button" class="hm-link-btn" data-filter-inventory-cat="${escapeHtml(r.category)}">Abrir itens desta categoria</button></div>
                </article>
              `
                )
                .join('')}
            </div>
          `
          }
        </section>
      `;
    } else if (state.dashTab === 'aquisicoes') {
      const closed = state.acquisitions.filter((a) => a.closingDays !== null);
      const open = state.acquisitions.filter((a) => a.closingDays === null);

      const renderAcqRow = (a) => {
        const pctPaid = a.paidCents && a.paidCents > 0 ? formatPct((a.recoveredCashCents / a.paidCents) * 100) : 'Indisponível';
        const pctContracted =
          a.contractedCostCents && a.contractedCostCents > 0
            ? formatPct((a.recoveredCashCents / a.contractedCostCents) * 100)
            : 'Indisponível';
        return `
          <tr>
            <td>
              <strong>${escapeHtml(a.title)}</strong>
              <div class="hm-hint">${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)}</div>
            </td>
            <td>${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}</td>
            <td class="hm-num">${formatBRL(a.contractedCostCents)}<div class="hm-hint">Pago: ${formatBRL(a.paidCents)}</div></td>
            <td class="hm-num">${formatBRL(a.recoveredCashCents)}<div class="hm-hint">Pago: ${pctPaid} · Contr.: ${pctContracted}</div></td>
            <td class="hm-num" style="font-weight:700;color:${a.realizedProfitCents !== null && a.realizedProfitCents < 0 ? 'var(--hm-loss)' : 'var(--hm-text)'}">${formatBRL(a.realizedProfitCents)}</td>
            <td class="hm-num">${a.recoveryDays ? `${a.recoveryDays} d` : 'Não recuperado'}</td>
            <td><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Detalhe</button></td>
          </tr>
        `;
      };

      const renderAcqCard = (a) => `
        <article class="hm-record-card">
          <div class="hm-record-head">
            <strong class="hm-record-title">${escapeHtml(a.title)}</strong>
            ${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}
          </div>
          <dl class="hm-dl-grid">
            <div><dt>Custo contratado</dt><dd class="hm-num">${formatBRL(a.contractedCostCents)}</dd></div>
            <div><dt>Desembolso pago</dt><dd class="hm-num">${formatBRL(a.paidCents)}</dd></div>
            <div><dt>Recuperação líquida</dt><dd class="hm-num">${formatBRL(a.recoveredCashCents)}</dd></div>
            <div><dt>Lucro realizado</dt><dd class="hm-num">${formatBRL(a.realizedProfitCents)}</dd></div>
          </dl>
          ${a.projectedExtraCents > 0 ? `<p class="hm-hint">Projeção separada (estimativa): ${formatBRL(a.projectedExtraCents)} — nunca comparada ao lucro fechado.</p>` : ''}
          <div><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe da aquisição</button></div>
        </article>
      `;

      tabBody = `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Lotes fechados vs abertos, recuperação de capital e projeções (D-22)</div>
          <p>Visão consolidada por lote de origem (escopo de aquisições completas; filtros globais de período/categoria não recortam parcialmente um lote). Melhores/piores definitivos usam lotes encerrados com custo completo.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-lotes-fechados">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-lotes-fechados" class="hm-section-title">Lotes encerrados — melhores e piores aquisições (definitivo)</h2>
              <p class="hm-section-meta">Prejuízos reais aparecem negativos; nunca são mascarados como zero.</p>
            </div>
          </div>
          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Contratado / Pago</th>
                  <th class="hm-num">Recuperação de caixa (D-22)</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th class="hm-num">Prazo recup.</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>${closed.map(renderAcqRow).join('')}</tbody>
            </table>
          </div>
          <div class="hm-mobile-cards">${closed.map(renderAcqCard).join('')}</div>
        </section>

        <section class="hm-panel" aria-labelledby="sec-lotes-abertos">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-lotes-abertos" class="hm-section-title">Lotes em andamento / abertos (projeção separada do realizado)</h2>
              <p class="hm-section-meta">Itens com alocação pendente, custo desconhecido ou troca múltipla (D-07) exibem lucro indisponível.</p>
            </div>
          </div>
          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Contratado / Pago</th>
                  <th class="hm-num">Recuperação de caixa (D-22)</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th class="hm-num">Prazo recup.</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>${open.map(renderAcqRow).join('')}</tbody>
            </table>
          </div>
          <div class="hm-mobile-cards">${open.map(renderAcqCard).join('')}</div>
        </section>
      `;
    } else if (state.dashTab === 'patrimonio') {
      const realSnaps = state.patrimonySnapshots.filter((p) => p.nature.startsWith('Real'));
      const projSnaps = state.patrimonySnapshots.filter((p) => !p.nature.startsWith('Real'));

      tabBody = `
        <div class="hm-callout hm-callout-action">
          <div class="hm-callout-title">Evolução patrimonial (Escopo opcional · Decisões D-17 e D-23)</div>
          <p>Fotografias históricas ficam separadas da receita operacional e não são segmentadas por categoria de peça. Bens pessoais (PC próprio, notebook, celular) nunca entram como estoque de revenda nem lucro da empresa.</p>
        </div>

        <section class="hm-panel" aria-labelledby="sec-patrimonio">
          <div class="hm-section-head">
            <div>
              <h2 id="sec-patrimonio" class="hm-section-title">Fotografias patrimoniais conciliadas (ilustrativo)</h2>
              <p class="hm-section-meta">Dinheiro + Estoque conciliado sem somar agregado duas vezes; projeções separadas abaixo.</p>
            </div>
            <label class="hm-check-label">
              <input type="checkbox" data-toggle-personal-assets ${state.showPersonalAssets ? 'checked' : ''}>
              <span>Exibir coluna separada de bens pessoais (opcional D-17)</span>
            </label>
          </div>

          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Período</th>
                  <th>Natureza</th>
                  <th class="hm-num">Caixa (detalhe)</th>
                  <th class="hm-num">Estoque a custo</th>
                  <th class="hm-num">Empresarial conciliado</th>
                  ${state.showPersonalAssets ? '<th class="hm-num">Bens pessoais (fora da empresa)</th>' : ''}
                </tr>
              </thead>
              <tbody>
                ${realSnaps
                  .map(
                    (p) => `
                  <tr>
                    <td><strong>${escapeHtml(p.period)}</strong></td>
                    <td>${badgeHtml(p.nature, 'gain', '✓')}</td>
                    <td class="hm-num">${formatBRL(p.cashCents)}</td>
                    <td class="hm-num">${formatBRL(p.stockCostCents)}</td>
                    <td class="hm-num" style="font-weight:700">${formatBRL(p.cashAndStockTotalCents)}</td>
                    ${state.showPersonalAssets ? `<td class="hm-num">${formatBRL(p.personalAssetsCents)}<div class="hm-hint">${escapeHtml(p.personalDetail)}</div></td>` : ''}
                  </tr>
                `
                  )
                  .join('')}
                ${projSnaps
                  .map(
                    (p) => `
                  <tr>
                    <td><strong>${escapeHtml(p.period)}</strong></td>
                    <td>${badgeHtml(p.nature, 'attention', '!')}</td>
                    <td class="hm-num">Indisponível</td>
                    <td class="hm-num">Indisponível</td>
                    <td class="hm-num">${formatBRL(p.cashAndStockTotalCents)} <span class="hm-hint">(projeção)</span></td>
                    ${state.showPersonalAssets ? `<td class="hm-num">${formatBRL(p.personalAssetsCents)}</td>` : ''}
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-mobile-cards">
            ${state.patrimonySnapshots
              .map(
                (p) => `
              <article class="hm-record-card">
                <div class="hm-record-head">
                  <strong class="hm-record-title">${escapeHtml(p.period)}</strong>
                  ${badgeHtml(p.nature, p.nature.startsWith('Real') ? 'gain' : 'attention', p.nature.startsWith('Real') ? '✓' : '!')}
                </div>
                <dl class="hm-dl-grid">
                  <div><dt>Caixa</dt><dd class="hm-num">${formatBRL(p.cashCents)}</dd></div>
                  <div><dt>Estoque a custo</dt><dd class="hm-num">${formatBRL(p.stockCostCents)}</dd></div>
                  <div><dt>Empresarial conciliado</dt><dd class="hm-num">${formatBRL(p.cashAndStockTotalCents)}</dd></div>
                  ${state.showPersonalAssets ? `<div><dt>Bens pessoais (separado)</dt><dd class="hm-num">${formatBRL(p.personalAssetsCents)}</dd></div>` : ''}
                </dl>
              </article>
            `
              )
              .join('')}
          </div>

          <div class="hm-actions-row" style="margin-top:0.85rem">
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-open-import-patrimonio>Abrir importação patrimonial (RF-10.5)</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Dashboard e inteligência comercial</h1>
            <p class="hm-page-desc">Valores ilustrativos de exemplo para validação de UX-01. Nenhuma regra financeira entra em vigor por aparecer neste protótipo.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-open-new-op>Nova operação</button>
          </div>
        </div>
        ${tabsHtml}
        ${filtersHtml}
        ${tabBody}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 1A · AQUISIÇÕES (LISTA, WIZARD 3 ETAPAS E DETALHE)
  // =========================================================================
  function renderAcquisitionsList() {
    const simulated = renderSimulatedState('Aquisições e lotes', 'Registrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const filtered = state.acquisitions.filter((a) => state.acqFilterCost === 'todos' || a.costStatus === state.acqFilterCost);

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Aquisições e lotes</h1>
            <p class="hm-page-desc">Cadastre PC completo, kit, lote ou peça avulsa, acompanhe alocação de custo e recuperação de capital.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
          </div>
        </div>

        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Alocação de custos e despesas de entrada (D-04 e D-05 pendentes)</div>
          <p>Lotes com alocação pendente ou custo desconhecido ficam explicitamente sinalizados e não exibem lucro individual definitivo até a confirmação do custo (RF-01 / CA-14).</p>
        </div>

        <section class="hm-panel" aria-label="Filtros de aquisições">
          <div class="hm-actions-row" role="group" aria-label="Filtrar por situação de custo">
            ${[
              ['todos', 'Todas as aquisições'],
              ['alocado', 'Custo alocado'],
              ['pendente_alocacao', 'Alocação pendente'],
              ['desconhecido', 'Custo desconhecido'],
            ]
              .map(([val, label]) => `<button type="button" class="hm-tab" data-acq-filter="${val}" aria-pressed="${state.acqFilterCost === val}">${escapeHtml(label)}</button>`)
              .join('')}
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="lista-aquisicoes-titulo">
          <div class="hm-section-head">
            <h2 id="lista-aquisicoes-titulo" class="hm-section-title">Lotes de exemplo (${filtered.length})</h2>
            <span class="hm-section-meta">Clique para abrir itens, linha do tempo e recuperação</span>
          </div>

          <div class="hm-desktop-table hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Aquisição</th>
                  <th>Situação</th>
                  <th class="hm-num">Custo contratado</th>
                  <th class="hm-num">Desembolso pago</th>
                  <th class="hm-num">Recuperado</th>
                  <th class="hm-num">Lucro realizado</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>
                ${filtered
                  .map(
                    (a) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(a.title)}</strong>
                      <div class="hm-hint">${escapeHtml(a.id)} · ${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)} · ${escapeHtml(a.allocationMode)}</div>
                    </td>
                    <td>${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}</td>
                    <td class="hm-num">${formatBRL(a.contractedCostCents)}</td>
                    <td class="hm-num">${formatBRL(a.paidCents)}</td>
                    <td class="hm-num">${formatBRL(a.recoveredCashCents)}</td>
                    <td class="hm-num">${formatBRL(a.realizedProfitCents)}</td>
                    <td><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe</button></td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-mobile-cards">
            ${filtered
              .map(
                (a) => `
              <article class="hm-record-card">
                <div class="hm-record-head">
                  <div>
                    <strong class="hm-record-title">${escapeHtml(a.title)}</strong>
                    <p class="hm-record-sub">${escapeHtml(a.id)} · ${escapeHtml(a.type)} · ${escapeHtml(a.dateBr)}</p>
                  </div>
                  ${badgeHtml(a.status, a.statusTone, statusSymbol(a.statusTone))}
                </div>
                <dl class="hm-dl-grid">
                  <div><dt>Custo contratado</dt><dd class="hm-num">${formatBRL(a.contractedCostCents)}</dd></div>
                  <div><dt>Pago (caixa)</dt><dd class="hm-num">${formatBRL(a.paidCents)}</dd></div>
                  <div><dt>Recuperado</dt><dd class="hm-num">${formatBRL(a.recoveredCashCents)}</dd></div>
                  <div><dt>Lucro realizado</dt><dd class="hm-num">${formatBRL(a.realizedProfitCents)}</dd></div>
                </dl>
                <div><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(a.id)}">Abrir detalhe e itens</button></div>
              </article>
            `
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
  }

  function computeAcqAllocationState() {
    const w = state.acqWizard;
    const contractedCents = w.costMode === 'desconhecido' ? null : parseReaisToCents(w.contractedReais);
    const expenseCents = w.costMode === 'desconhecido' ? 0 : parseReaisToCents(w.entryExpenseReais) || 0;
    const distributableCents = contractedCents === null ? null : contractedCents + expenseCents;
    const paidCents =
      w.costMode === 'desconhecido'
        ? null
        : w.paymentMode === 'vista'
          ? distributableCents
          : w.paymentMode === 'prazo'
            ? 0
            : parseReaisToCents(w.paidNowReais) || 0;

    let computedAlloc = w.components.map(() => null);
    if (w.costMode !== 'desconhecido' && w.allocationMode === 'proporcional' && distributableCents !== null) {
      computedAlloc = allocateLargestRemainder(distributableCents, w.components.map((c) => c.weight));
    } else if (w.costMode !== 'desconhecido' && w.allocationMode === 'manual') {
      computedAlloc = w.components.map((c) => c.manualCents);
    }
    const allocatedSum = computedAlloc.reduce((acc, v) => acc + (v || 0), 0);
    const allocDiff = distributableCents !== null ? distributableCents - allocatedSum : 0;
    return { contractedCents, expenseCents, distributableCents, paidCents, computedAlloc, allocatedSum, allocDiff };
  }

  function renderAcquisitionWizard() {
    const simulated = renderSimulatedState('Nova aquisição', 'Voltar à lista de aquisições', 'aquisicoes');
    if (simulated) return simulated;

    const w = state.acqWizard;
    const { contractedCents, expenseCents, distributableCents, paidCents, computedAlloc, allocatedSum, allocDiff } = computeAcqAllocationState();

    const steps = [
      { n: 1, label: 'Dados da compra' },
      { n: 2, label: 'Componentes e custo' },
      { n: 3, label: 'Revisão e confirmação' },
    ];

    let stepContent = '';
    if (w.step === 1) {
      stepContent = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.85rem">1. Dados da aquisição e pagamento</h2>
          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="acq-type">Tipo de operação</label>
              <select id="acq-type" class="hm-select" data-acq-field="type">
                ${['PC completo', 'Kit', 'Lote', 'Peça avulsa']
                  .map((t) => `<option value="${t}" ${w.type === t ? 'selected' : ''}>${t}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-date">Data da aquisição (competência · D-06)</label>
              <input id="acq-date" type="date" class="hm-input" value="${escapeHtml(w.date)}" data-acq-field="date">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-title">Título identificador</label>
              <input id="acq-title" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.title)}" placeholder="Ex.: PC Gamer RTX 4060…" data-acq-field="title">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="acq-seller">Vendedor / origem (opcional)</label>
              <input id="acq-seller" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.seller)}" placeholder="Ex.: Particular ou fornecedor…" data-acq-field="seller">
            </div>
          </div>

          <fieldset class="hm-fieldset" style="margin-top:1rem">
            <legend>Situação do custo de aquisição (RF-01)</legend>
            <div class="hm-actions-row">
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="conhecido" data-acq-field="costMode" ${w.costMode === 'conhecido' ? 'checked' : ''}>
                <span>Custo conhecido</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="pendente" data-acq-field="costMode" ${w.costMode === 'pendente' ? 'checked' : ''}>
                <span>Custo conhecido, alocar componentes depois</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="acq-cost-mode" value="desconhecido" data-acq-field="costMode" ${w.costMode === 'desconhecido' ? 'checked' : ''}>
                <span>Custo desconhecido (ausente ≠ zero)</span>
              </label>
            </div>
          </fieldset>

          ${
            w.costMode === 'desconhecido'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-top:0.85rem">
              <div class="hm-callout-title">Custo desconhecido registrado como ausente</div>
              <p>O lote e seus itens ficarão sinalizados como custo desconhecido. Lucro individual e ROI permanecerão como “Indisponível” até complemento, sem presumir R$ 0,00.</p>
            </div>
          `
              : `
            <div class="hm-form-grid" style="margin-top:0.9rem">
              <div class="hm-field">
                <label class="hm-label" for="acq-contracted">Valor contratado (R$)</label>
                <input id="acq-contracted" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.contractedReais)}" placeholder="Ex.: 3500,00…" data-acq-field="contractedReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="acq-expense">Despesas iniciais de entrada (frete/retirada · D-05)</label>
                <input id="acq-expense" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.entryExpenseReais)}" placeholder="Ex.: 100,00…" data-acq-field="entryExpenseReais">
                <span class="hm-hint">Decisão D-05 pendente: confirmar se entra no custo distribuível.</span>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="acq-pay-mode">Condição de pagamento (Caixa ≠ Competência)</label>
                <select id="acq-pay-mode" class="hm-select" data-acq-field="paymentMode">
                  <option value="vista" ${w.paymentMode === 'vista' ? 'selected' : ''}>Pago integralmente à vista</option>
                  <option value="parcial" ${w.paymentMode === 'parcial' ? 'selected' : ''}>Pagamento parcial (restante a pagar)</option>
                  <option value="prazo" ${w.paymentMode === 'prazo' ? 'selected' : ''}>A prazo (R$ 0,00 pago hoje)</option>
                </select>
              </div>
              ${
                w.paymentMode === 'parcial'
                  ? `
                <div class="hm-field">
                  <label class="hm-label" for="acq-paid-now">Valor desembolsado agora (Caixa · R$)</label>
                  <input id="acq-paid-now" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.paidNowReais)}" placeholder="Ex.: 2000,00…" data-acq-field="paidNowReais">
                </div>
              `
                  : ''
              }
              <div class="hm-field">
                <label class="hm-label" for="acq-cash-date">Data efetiva do pagamento (Caixa)</label>
                <input id="acq-cash-date" type="date" class="hm-input" value="${escapeHtml(w.cashDate)}" data-acq-field="cashDate">
              </div>
            </div>
          `
          }

          <div class="hm-actions-row" style="margin-top:1.1rem;justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-step="2">Avançar para componentes</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepContent = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <div>
              <h2 class="hm-section-title" tabindex="-1" data-step-heading>2. Componentes recebidos e alocação de custo</h2>
              <p class="hm-section-meta">Cada unidade física recebe SKU próprio. Custo distribuível: <strong class="hm-num" data-live="acq-distributable">${formatBRL(distributableCents)}</strong></p>
            </div>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-acq-demo-100>Simular divisão 34/33/33 (CA-02)</button>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-acq-add-comp>Adicionar componente</button>
            </div>
          </div>

          ${
            w.costMode === 'desconhecido'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Custo desconhecido selecionado na etapa 1</div>
              <p>Os componentes serão cadastrados sem custo atribuído (ausente ≠ zero).</p>
            </div>
          `
              : `
            <div class="hm-actions-row" style="margin-bottom:0.85rem" role="group" aria-label="Modo de alocação de custo">
              <button type="button" class="hm-tab" data-acq-alloc-mode="proporcional" aria-pressed="${w.allocationMode === 'proporcional'}">Proporcional (maior resto · D-04)</button>
              <button type="button" class="hm-tab" data-acq-alloc-mode="manual" aria-pressed="${w.allocationMode === 'manual'}">Manual em centavos</button>
              <button type="button" class="hm-tab" data-acq-alloc-mode="pendente" aria-pressed="${w.allocationMode === 'pendente'}">Deixar alocação pendente</button>
            </div>
          `
          }

          ${
            w.allocationMode === 'pendente' || w.costMode === 'pendente'
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Alocação pendente sinalizada</div>
              <p>Você poderá cadastrar as peças agora e distribuir o custo depois. Enquanto pendente, o lucro individual das unidades ficará indisponível (RF-01).</p>
            </div>
          `
              : ''
          }

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.85rem">
            ${w.components
              .map((c, idx) => {
                const costVal = computedAlloc[idx];
                return `
                <div class="hm-panel-subtle">
                  <div class="hm-record-head" style="margin-bottom:0.5rem">
                    <strong>Unidade ${idx + 1}</strong>
                    ${w.components.length > 1 ? `<button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-acq-remove-comp="${idx}">Remover</button>` : ''}
                  </div>
                  <div class="hm-form-grid">
                    <div class="hm-field">
                      <label class="hm-label" for="comp-name-${idx}">Modelo / descrição</label>
                      <input id="comp-name-${idx}" type="text" class="hm-input" value="${escapeHtml(c.name)}" data-comp-idx="${idx}" data-comp-field="name">
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-cat-${idx}">Categoria e condição</label>
                      <div class="hm-actions-row">
                        <select id="comp-cat-${idx}" class="hm-select" style="flex:1" data-comp-idx="${idx}" data-comp-field="category">
                          ${['GPU', 'CPU', 'Fonte', 'Placa-mãe', 'SSD / RAM', 'Monitor']
                            .map((cat) => `<option value="${cat}" ${c.category === cat ? 'selected' : ''}>${cat}</option>`)
                            .join('')}
                        </select>
                        <select aria-label="Condição da unidade ${idx + 1}" class="hm-select" style="flex:1" data-comp-idx="${idx}" data-comp-field="condition">
                          ${['Novo aberto', 'Seminovo', 'Usado', 'Com defeito']
                            .map((cond) => `<option value="${cond}" ${c.condition === cond ? 'selected' : ''}>${cond}</option>`)
                            .join('')}
                        </select>
                      </div>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-status-${idx}">Situação inicial</label>
                      <select id="comp-status-${idx}" class="hm-select" data-comp-idx="${idx}" data-comp-field="status">
                        ${['Disponível', 'Aguardando avaliação', 'Em manutenção']
                          .map((st) => `<option value="${st}" ${c.status === st ? 'selected' : ''}>${st}</option>`)
                          .join('')}
                      </select>
                    </div>
                    <div class="hm-field">
                      <label class="hm-label" for="comp-cost-${idx}">
                        ${w.allocationMode === 'proporcional' ? 'Peso / estimativa de revenda (R$)' : w.allocationMode === 'manual' ? 'Custo atribuído manual (R$)' : 'Custo atribuído'}
                      </label>
                      ${
                        w.costMode === 'desconhecido' || w.allocationMode === 'pendente'
                          ? `<input id="comp-cost-${idx}" type="text" class="hm-input" value="Indisponível (${w.costMode === 'desconhecido' ? 'custo desconhecido' : 'alocação pendente'})" disabled>`
                          : w.allocationMode === 'proporcional'
                            ? `<input id="comp-cost-${idx}" type="number" min="1" step="1" class="hm-input hm-num" value="${escapeHtml(c.weight)}" data-comp-idx="${idx}" data-comp-field="weight">
                               <span class="hm-hint">Parcela calculada (ilustrativo): <strong class="hm-num" data-live="comp-alloc-${idx}">${formatBRL(costVal)}</strong></span>`
                            : `<input id="comp-cost-${idx}" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(centsToInput(c.manualCents))}" data-comp-idx="${idx}" data-comp-field="manualCents">`
                      }
                    </div>
                  </div>
                </div>
              `;
              })
              .join('')}
          </div>

          ${
            w.costMode !== 'desconhecido' && w.allocationMode !== 'pendente'
              ? `
            <div class="hm-callout ${allocDiff === 0 ? 'hm-callout-gain' : 'hm-callout-loss'}" data-live="acq-alloc-callout">
              <div class="hm-callout-title" data-live="acq-alloc-title">Conferência de soma exata: ${formatBRL(allocatedSum)} de ${formatBRL(distributableCents)}</div>
              <p data-live="acq-alloc-desc">${allocDiff === 0 ? 'A soma das parcelas bate exatamente com o custo distribuível (centavos exatos).' : `Diferença de ${formatBRL(Math.abs(allocDiff))}. Ajuste os valores manuais ou use alocação proporcional antes de confirmar.`}</p>
            </div>
          `
              : ''
          }

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-acq-step="1">Voltar aos dados</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-step="3">Revisar antes de confirmar</button>
          </div>
        </section>
      `;
    } else {
      const pendingAlloc = w.costMode === 'pendente' || w.allocationMode === 'pendente';
      const unknownCost = w.costMode === 'desconhecido';
      const canConfirm = unknownCost || pendingAlloc || allocDiff === 0;

      stepContent = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">3. Revisão antes de confirmar a aquisição</h2>
          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Operação e competência</p>
              <p class="hm-record-title">${escapeHtml(w.title)}</p>
              <p class="hm-hint">${escapeHtml(w.type)} · Data: ${escapeHtml(formatDateBr(w.date))} · ${w.components.length} unidade(s)</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Custo distribuível</p>
              <p class="hm-kpi-value hm-num">${unknownCost ? 'Desconhecido' : formatBRL(distributableCents)}</p>
              <p class="hm-hint">Contratado: ${formatBRL(contractedCents)} + Entrada (D-05): ${formatBRL(expenseCents)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Caixa efetivo agora</p>
              <p class="hm-kpi-value hm-num">${unknownCost ? 'Não informado' : formatBRL(paidCents)}</p>
              <p class="hm-hint">Obrigação restante: ${unknownCost ? 'Desconhecida' : formatBRL(Math.max(0, (distributableCents || 0) - (paidCents || 0)))}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Situação da alocação</p>
              <div style="margin-top:0.25rem">
                ${
                  unknownCost
                    ? badgeHtml('Custo desconhecido', 'attention', '!')
                    : pendingAlloc
                      ? badgeHtml('Alocação pendente', 'attention', '!')
                      : badgeHtml('Soma exata conferida', 'gain', '✓')
                }
              </div>
            </div>
          </div>

          <div class="hm-table-wrap" style="margin-bottom:1rem">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Componente</th>
                  <th>Categoria / condição</th>
                  <th>Situação</th>
                  <th class="hm-num">Custo atribuído</th>
                </tr>
              </thead>
              <tbody>
                ${w.components
                  .map(
                    (c, idx) => `
                  <tr>
                    <td><strong>${escapeHtml(c.name)}</strong></td>
                    <td>${escapeHtml(c.category)} · ${escapeHtml(c.condition)}</td>
                    <td>${badgeHtml(c.status, c.status === 'Disponível' ? 'gain' : 'attention', statusSymbol(c.status === 'Disponível' ? 'gain' : 'attention'))}</td>
                    <td class="hm-num">${unknownCost || pendingAlloc ? 'Indisponível' : formatBRL(computedAlloc[idx])}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>

          <div class="hm-callout hm-callout-action" style="margin-bottom:1rem">
            <div class="hm-callout-title">Simulação local de UX-01 (persistência real em EST-01)</div>
            <p>Confirmar aqui grava apenas na sessão atual deste navegador para validar o fluxo até o detalhe do lote e o estoque.</p>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-acq-step="2">Voltar aos componentes</button>
            <button type="button" class="hm-btn hm-btn-primary" data-acq-confirm ${canConfirm ? '' : 'disabled'}>Confirmar entrada da aquisição</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Nova aquisição</h1>
            <p class="hm-page-desc">Fluxo em etapas para evitar formulários extensos em tela única (Seção 5.1 / RF-01).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Voltar para aquisições</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da nova aquisição">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-acq-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepContent}
      </div>
    `;
  }

  function renderAcquisitionDetail() {
    const simulated = renderSimulatedState('Detalhe da aquisição', 'Voltar às aquisições', 'aquisicoes');
    if (simulated) return simulated;

    const acq = state.acquisitions.find((a) => a.id === state.routeParam) || state.acquisitions[0];
    const items = state.inventory.filter((it) => it.acquisitionId === acq.id);
    const pctPaid = acq.paidCents && acq.paidCents > 0 ? formatPct((acq.recoveredCashCents / acq.paidCents) * 100) : 'Indisponível';
    const pctContracted =
      acq.contractedCostCents && acq.contractedCostCents > 0
        ? formatPct((acq.recoveredCashCents / acq.contractedCostCents) * 100)
        : 'Indisponível';

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <div class="hm-actions-row" style="margin-bottom:0.35rem">
              ${badgeHtml(acq.status, acq.statusTone, statusSymbol(acq.statusTone))}
              <span class="hm-hint">${escapeHtml(acq.id)} · ${escapeHtml(acq.type)} · ${escapeHtml(acq.dateBr)} · ${acq.ageDays} dias</span>
            </div>
            <h1 class="hm-page-title">${escapeHtml(acq.title)}</h1>
            <p class="hm-page-desc">${escapeHtml(acq.notes)}</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="aquisicoes">Voltar às aquisições</button>
            <button type="button" class="hm-btn hm-btn-primary" data-nav="troca-nova">Registrar troca</button>
          </div>
        </div>

        <section class="hm-kpi-grid" aria-label="Resumo financeiro da aquisição">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo contratado e pago</span>
            <span class="hm-kpi-value">${formatBRL(acq.contractedCostCents)}</span>
            <span class="hm-kpi-foot">Pago: ${formatBRL(acq.paidCents)} · ${escapeHtml(acq.paymentStatus)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Recuperação líquida de caixa (D-22)</span>
            <span class="hm-kpi-value hm-kpi-value-gain">${formatBRL(acq.recoveredCashCents)}</span>
            <span class="hm-kpi-foot">Sobre pago: ${pctPaid} · Sobre contratado: ${pctContracted}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Lucro realizado acumulado</span>
            <span class="hm-kpi-value ${acq.realizedProfitCents !== null && acq.realizedProfitCents < 0 ? 'hm-kpi-value-loss' : ''}">${formatBRL(acq.realizedProfitCents)}</span>
            <span class="hm-kpi-foot">${acq.realizedProfitCents === null ? 'Indisponível (alocação, custo ou D-07 pendente)' : 'Somente saídas concluídas com custo válido'}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Recebíveis e remanescente</span>
            <span class="hm-kpi-value">${formatBRL(acq.receivablesCents)}</span>
            <span class="hm-kpi-foot">Estoque a custo: ${formatBRL(acq.remainingStockCostCents)} · Projeção separada: ${formatBRL(acq.projectedExtraCents)}</span>
          </div>
        </section>

        <section class="hm-panel" aria-labelledby="acq-itens-titulo">
          <div class="hm-section-head">
            <div>
              <h2 id="acq-itens-titulo" class="hm-section-title">Itens e descendentes vinculados (${items.length})</h2>
              <p class="hm-section-meta">Inclui peças originais e itens recebidos em cadeias de trocas.</p>
            </div>
          </div>

          ${
            items.length === 0
              ? `<p class="hm-page-desc">Neste exemplo resumido, os componentes encerrados já foram liquidados ou não constam como unidades ativas.</p>`
              : `
            <div class="hm-desktop-table hm-table-wrap">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>SKU / Item</th>
                    <th>Origem / Linhagem</th>
                    <th>Situação</th>
                    <th class="hm-num">Custo atribuído</th>
                    <th class="hm-num">Anúncio / Venda</th>
                    <th>Ação</th>
                  </tr>
                </thead>
                <tbody>
                  ${items
                    .map(
                      (it) => `
                    <tr>
                      <td><strong>${escapeHtml(it.title)}</strong><div class="hm-hint" translate="no">${escapeHtml(it.sku)} · ${escapeHtml(it.condition)}</div></td>
                      <td>${escapeHtml(it.originSummary)}</td>
                      <td>${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}</td>
                      <td class="hm-num">${formatBRL(it.costCents)}<div class="hm-hint">${escapeHtml(it.costNote)}</div></td>
                      <td class="hm-num">${it.soldPriceCents ? `Vendido: ${formatBRL(it.soldPriceCents)}` : formatBRL(it.announcedPriceCents)}</td>
                      <td><button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Detalhe</button></td>
                    </tr>
                  `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            <div class="hm-mobile-cards">
              ${items
                .map(
                  (it) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <strong class="hm-record-title">${escapeHtml(it.title)}</strong>
                    ${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}
                  </div>
                  <p class="hm-hint">${escapeHtml(it.originSummary)} · ${escapeHtml(it.costNote)}</p>
                  <div><button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Abrir detalhe e histórico</button></div>
                </article>
              `
                )
                .join('')}
            </div>
          `
          }
        </section>

        <section class="hm-panel" aria-labelledby="acq-timeline-titulo">
          <h2 id="acq-timeline-titulo" class="hm-section-title" style="margin-bottom:0.75rem">Linha do tempo do lote</h2>
          <ol class="hm-timeline">
            ${acq.timeline
              .map(
                (ev) => `
              <li class="hm-timeline-item">
                <div class="hm-record-head">
                  <strong>${escapeHtml(ev.kind)}</strong>
                  <span class="hm-hint hm-num">${escapeHtml(ev.date)}</span>
                </div>
                <p style="font-size:0.875rem;color:var(--hm-text-secondary)">${escapeHtml(ev.text)}</p>
              </li>
            `
              )
              .join('')}
          </ol>
        </section>
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 1B · ESTOQUE (BUSCA SEM DESTRUIR FOCO, FILTROS, DETALHE)
  // =========================================================================
  function getFilteredInventory() {
    const query = state.invSearch.trim().toLowerCase();
    return state.inventory.filter((it) => {
      if (query) {
        const hay = `${it.sku} ${it.title} ${it.brand} ${it.model} ${it.category} ${it.originSummary}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      if (state.invStatus !== 'Todos' && it.status !== state.invStatus) return false;
      if (state.invCondition !== 'Todas' && it.condition !== state.invCondition) return false;
      if (state.invCategory !== 'Todas' && it.category !== state.invCategory) return false;
      if (state.invOrigin !== 'Todas' && it.acquisitionId !== state.invOrigin) return false;
      if (state.invAge !== 'Todas') {
        if (state.invAge === '0-15' && it.ageDays > 15) return false;
        if (state.invAge === '16-30' && (it.ageDays < 16 || it.ageDays > 30)) return false;
        if (state.invAge === '31-45' && (it.ageDays < 31 || it.ageDays > 45)) return false;
        if (state.invAge === '46+' && it.ageDays < 46) return false;
      }
      return true;
    });
  }

  function renderInventoryResultsInner(filtered) {
    return `
      <div class="hm-section-head">
        <h2 id="estoque-lista-titulo" class="hm-section-title">Itens cadastrados (${filtered.length})</h2>
        <span class="hm-section-meta">Status sempre com texto e símbolo · acesso direto à origem e ao histórico</span>
      </div>

      ${
        filtered.length === 0
          ? `
        <div class="hm-panel-subtle">
          <p>Nenhum item encontrado com os filtros informados.</p>
          <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" style="margin-top:0.5rem" data-inv-clear>Limpar filtros</button>
        </div>
      `
          : `
        <div class="hm-desktop-table hm-table-wrap">
          <table class="hm-table">
            <thead>
              <tr>
                <th>SKU / Modelo</th>
                <th>Situação</th>
                <th>Idade</th>
                <th class="hm-num">Custo atribuído</th>
                <th class="hm-num">Preço anunciado</th>
                <th>Origem</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map(
                  (it) => `
                <tr>
                  <td>
                    <strong>${escapeHtml(it.title)}</strong>
                    <div class="hm-hint"><span translate="no">${escapeHtml(it.sku)}</span> · ${escapeHtml(it.category)} · ${escapeHtml(it.condition)}</div>
                  </td>
                  <td>${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}</td>
                  <td>
                    <span class="hm-num">${it.ageDays} d</span>
                    <div class="hm-hint">${escapeHtml(it.ageTier)}</div>
                  </td>
                  <td class="hm-num">
                    ${formatBRL(it.costCents)}
                    <div class="hm-hint">${it.costCents === null ? 'Pendente / desconhecido' : 'Atribuído'}</div>
                  </td>
                  <td class="hm-num">${formatBRL(it.announcedPriceCents)}</td>
                  <td><button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(it.acquisitionId)}">${escapeHtml(it.acquisitionId)}</button></td>
                  <td><button type="button" class="hm-link-btn" data-open-item="${escapeHtml(it.id)}">Detalhe</button></td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>

        <div class="hm-mobile-cards">
          ${filtered
            .map(
              (it) => `
            <article class="hm-record-card">
              <div class="hm-record-head">
                <div class="hm-min-w-0">
                  <strong class="hm-record-title">${escapeHtml(it.title)}</strong>
                  <p class="hm-record-sub"><span translate="no">${escapeHtml(it.sku)}</span> · ${escapeHtml(it.category)} · ${escapeHtml(it.condition)}</p>
                </div>
                ${badgeHtml(it.status, it.statusTone, statusSymbol(it.statusTone))}
              </div>
              <dl class="hm-dl-grid">
                <div><dt>Custo atribuído</dt><dd class="hm-num">${formatBRL(it.costCents)}</dd></div>
                <div><dt>Preço anunciado</dt><dd class="hm-num">${formatBRL(it.announcedPriceCents)}</dd></div>
                <div><dt>Idade em estoque</dt><dd class="hm-num">${it.ageDays} d (${escapeHtml(it.ageTier.split(' ')[0])})</dd></div>
                <div><dt>Origem</dt><dd>${escapeHtml(it.originSummary)}</dd></div>
              </dl>
              <div class="hm-actions-row">
                <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-open-item="${escapeHtml(it.id)}">Detalhe e histórico</button>
                <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-open-acq="${escapeHtml(it.acquisitionId)}">Abrir origem (${escapeHtml(it.acquisitionId)})</button>
              </div>
            </article>
          `
            )
            .join('')}
        </div>
      `
      }
    `;
  }

  function renderInventory() {
    const simulated = renderSimulatedState('Estoque', 'Cadastrar primeira aquisição', 'aquisicao-nova');
    if (simulated) return simulated;

    const physicalCount = state.inventory.filter((i) => i.physicalInStock).length;
    const availableCount = state.inventory.filter((i) => i.availableForSale).length;
    const reservedCount = state.inventory.filter((i) => i.status === 'Reservado').length;
    const maintenanceCount = state.inventory.filter((i) => i.status === 'Em manutenção').length;
    const pendingCostCount = state.inventory.filter((i) => i.costCents === null).length;
    const filtered = getFilteredInventory();

    const scopeBanner = state.drilldownScope
      ? `
      <div class="hm-callout hm-callout-action">
        <div class="hm-callout-title">Recorte trazido do Dashboard: ${escapeHtml(state.drilldownScope.periodLabel)} · ${escapeHtml(state.drilldownScope.sourceLabel)} · Categoria ${escapeHtml(state.drilldownScope.category)}</div>
        <p>O estoque ativo exibe as unidades correspondentes à categoria selecionada. <button type="button" class="hm-link-btn" data-clear-drilldown>Limpar recorte</button> · <button type="button" class="hm-link-btn" data-nav="dashboard">Voltar ao Dashboard</button></p>
      </div>
    `
      : '';

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Estoque de unidades</h1>
            <p class="hm-page-desc">Estoque físico e disponível são sempre contados separadamente. Itens reservados saem do disponível, mas permanecem no físico (RF-02).</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="aquisicao-nova">Nova aquisição</button>
          </div>
        </div>

        ${scopeBanner}

        <section class="hm-kpi-grid" aria-label="Contadores de estoque">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Estoque físico total</span>
            <span class="hm-kpi-value">${numFormatter.format(physicalCount)} un.</span>
            <span class="hm-kpi-foot">Inclui disponível, reservado, manutenção e devolvido</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Disponível para venda</span>
            <span class="hm-kpi-value hm-kpi-value-gain">${numFormatter.format(availableCount)} un.</span>
            <span class="hm-kpi-foot">Exclui ${reservedCount} reservado(s) e ${maintenanceCount} em manutenção</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo pendente / desconhecido</span>
            <span class="hm-kpi-value hm-kpi-value-attention">${numFormatter.format(pendingCostCount)} un.</span>
            <span class="hm-kpi-foot">Sinalizados explicitamente (D-04 / D-07 / CA-14)</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Filtro atual</span>
            <span class="hm-kpi-value" data-live="inv-filter-count">${numFormatter.format(filtered.length)} de ${numFormatter.format(state.inventory.length)}</span>
            <span class="hm-kpi-foot">Unidades exibidas na lista abaixo</span>
          </div>
        </section>

        <section class="hm-panel" aria-label="Busca e filtros de estoque">
          <div class="hm-filter-bar">
            <div class="hm-field" style="flex:2 1 220px">
              <label class="hm-label" for="inv-search">Buscar por modelo, marca, categoria ou SKU</label>
              <input id="inv-search" type="search" autocomplete="off" class="hm-input" value="${escapeHtml(state.invSearch)}" placeholder="Ex.: RTX, HM-GPU, Ryzen, Fonte…" data-inv-filter="search">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-status">Situação</label>
              <select id="inv-status" class="hm-select" data-inv-filter="status">
                ${['Todos', 'Disponível', 'Reservado', 'Em manutenção', 'Devolvido para avaliação', 'Vendido']
                  .map((s) => `<option value="${s}" ${state.invStatus === s ? 'selected' : ''}>${s}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-cat">Categoria</label>
              <select id="inv-cat" class="hm-select" data-inv-filter="category">
                ${['Todas', 'GPU', 'CPU', 'Fonte', 'SSD / RAM', 'Placa-mãe']
                  .map((c) => `<option value="${c}" ${state.invCategory === c ? 'selected' : ''}>${c}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-age">Faixa de idade (D-08)</label>
              <select id="inv-age" class="hm-select" data-inv-filter="age">
                <option value="Todas" ${state.invAge === 'Todas' ? 'selected' : ''}>Todas as idades</option>
                <option value="0-15" ${state.invAge === '0-15' ? 'selected' : ''}>0–15 dias (Saudável)</option>
                <option value="16-30" ${state.invAge === '16-30' ? 'selected' : ''}>16–30 dias (Atenção)</option>
                <option value="31-45" ${state.invAge === '31-45' ? 'selected' : ''}>31–45 dias (Parado)</option>
                <option value="46+" ${state.invAge === '46+' ? 'selected' : ''}>46+ dias (Crítico)</option>
              </select>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="inv-origin">Lote de origem</label>
              <select id="inv-origin" class="hm-select" data-inv-filter="origin">
                <option value="Todas" ${state.invOrigin === 'Todas' ? 'selected' : ''}>Todas as origens</option>
                ${state.acquisitions
                  .map((a) => `<option value="${a.id}" ${state.invOrigin === a.id ? 'selected' : ''}>${escapeHtml(a.id)}</option>`)
                  .join('')}
              </select>
            </div>
            <button type="button" class="hm-btn hm-btn-subtle" data-inv-clear>Limpar filtros</button>
          </div>
        </section>

        <section class="hm-panel" id="inventory-results-area" aria-labelledby="estoque-lista-titulo">
          ${renderInventoryResultsInner(filtered)}
        </section>
      </div>
    `;
  }

  function renderItemDetail() {
    const simulated = renderSimulatedState('Detalhe do item', 'Voltar ao estoque', 'estoque');
    if (simulated) return simulated;

    const item = state.inventory.find((i) => i.id === state.routeParam) || state.inventory[0];

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <div class="hm-actions-row" style="margin-bottom:0.35rem">
              ${badgeHtml(item.status, item.statusTone, statusSymbol(item.statusTone))}
              <span class="hm-hint" translate="no">${escapeHtml(item.sku)}</span>
              <span class="hm-hint">· ${escapeHtml(item.ageTier)} (${item.ageDays} dias)</span>
            </div>
            <h1 class="hm-page-title">${escapeHtml(item.title)}</h1>
            <p class="hm-page-desc">Origem: ${escapeHtml(item.originSummary)} · Condição: ${escapeHtml(item.condition)}</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="estoque">Voltar ao estoque</button>
            <button type="button" class="hm-btn hm-btn-subtle" data-open-acq="${escapeHtml(item.acquisitionId)}">Abrir lote de origem</button>
            ${item.availableForSale ? `<button type="button" class="hm-btn hm-btn-primary" data-sell-item="${escapeHtml(item.id)}">Vender ou reservar</button>` : ''}
          </div>
        </div>

        <section class="hm-kpi-grid" aria-label="Valores do item">
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Custo atribuído</span>
            <span class="hm-kpi-value">${formatBRL(item.costCents)}</span>
            <span class="hm-kpi-foot">${escapeHtml(item.costNote)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Preço anunciado (referência)</span>
            <span class="hm-kpi-value">${formatBRL(item.announcedPriceCents)}</span>
            <span class="hm-kpi-foot">Alterar anúncio registra histórico e não altera lucro realizado (CA-03).</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Mínimo e liquidação estimada</span>
            <span class="hm-kpi-value">${formatBRL(item.estimatedLiquidationCents)}</span>
            <span class="hm-kpi-foot">Preço mínimo: ${formatBRL(item.minPriceCents)}</span>
          </div>
          <div class="hm-kpi-card">
            <span class="hm-kpi-label">Manutenção e inspeção (D-05)</span>
            <span class="hm-kpi-value">${formatBRL(item.maintenanceCostCents)}</span>
            <span class="hm-kpi-foot">Abertura física: ${escapeHtml(item.openedPhysically)}</span>
          </div>
        </section>

        <div class="hm-two-col">
          <section class="hm-panel" aria-labelledby="item-spec-titulo">
            <h2 id="item-spec-titulo" class="hm-section-title" style="margin-bottom:0.65rem">Inspeção, avarias e ajuste de anúncio</h2>
            <p class="hm-page-desc" style="margin-bottom:0.85rem"><strong>Avarias e observações:</strong> ${escapeHtml(item.defects)}</p>

            <form id="item-price-form" data-item-price-id="${escapeHtml(item.id)}" class="hm-panel-subtle">
              <div class="hm-field">
                <label class="hm-label" for="new-announced-price">Simular alteração de preço anunciado (R$)</label>
                <div class="hm-actions-row">
                  <input id="new-announced-price" name="price" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" style="flex:1;min-width:140px" value="${escapeHtml(centsToInput(item.announcedPriceCents))}" placeholder="Ex.: 1100,00…">
                  <button type="submit" class="hm-btn hm-btn-primary">Atualizar anúncio</button>
                </div>
                <span class="hm-hint">Grava novo evento no histórico de preços desta sessão sem alterar resultados realizados.</span>
              </div>
            </form>

            <div class="hm-actions-row" style="margin-top:0.85rem">
              <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Fotos privadas de evidência" data-future-stage="EST-04 (D-16)" data-future-desc="Upload privado com limites de retenção e acesso restrito por empresa será validado em EST-04 conforme D-16.">Anexar foto privada (EST-04)</button>
              <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Registro de garantia" data-future-stage="GAR-01 (D-12)" data-future-desc="Cadastro manual de termos e alertas de vencimento de garantia será entregue em GAR-01.">Garantia (GAR-01)</button>
            </div>
          </section>

          <section class="hm-panel" aria-labelledby="item-price-hist-titulo">
            <h2 id="item-price-hist-titulo" class="hm-section-title" style="margin-bottom:0.65rem">Histórico de preços anunciados</h2>
            ${
              item.priceHistory.length === 0
                ? `<p class="hm-hint">Nenhum preço anunciado registrado ainda para esta unidade.</p>`
                : `
              <ol class="hm-timeline">
                ${item.priceHistory
                  .map(
                    (ph) => `
                  <li class="hm-timeline-item">
                    <div class="hm-record-head">
                      <strong class="hm-num">${formatBRL(ph.priceCents)}</strong>
                      <span class="hm-hint hm-num">${escapeHtml(ph.date)}</span>
                    </div>
                    <p class="hm-hint">${escapeHtml(ph.reason)}</p>
                  </li>
                `
                  )
                  .join('')}
              </ol>
            `
            }
          </section>
        </div>

        <section class="hm-panel" aria-labelledby="item-mov-titulo">
          <h2 id="item-mov-titulo" class="hm-section-title" style="margin-bottom:0.75rem">Histórico de movimentações e eventos</h2>
          <ol class="hm-timeline">
            ${item.movements
              .map(
                (mv) => `
              <li class="hm-timeline-item">
                <div class="hm-record-head">
                  <strong>${escapeHtml(mv.type)}</strong>
                  <span class="hm-hint hm-num">${escapeHtml(mv.date)}</span>
                </div>
                <p style="font-size:0.875rem;color:var(--hm-text-secondary)">${escapeHtml(mv.detail)}</p>
              </li>
            `
              )
              .join('')}
          </ol>
        </section>
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 2 · VENDAS E RESERVAS / SINAL
  // =========================================================================
  function renderSalesAndReservations() {
    const simulated = renderSimulatedState('Vendas e reservas', 'Registrar nova venda', 'venda-nova');
    if (simulated) return simulated;

    const scope = state.drilldownScope;
    const allowedMonths = scope ? new Set((PERIOD_META[scope.period] || PERIOD_META['dez-2026']).months) : null;
    const filteredSales = state.sales.filter((s) => {
      if (!scope) return true;
      if (scope.source === 'legado') return false; // vendas detalhadas de exemplo são do aplicativo
      if (allowedMonths && s.month && !allowedMonths.has(s.month)) return false;
      if (scope.category !== 'Todas' && s.category && s.category !== scope.category) return false;
      return true;
    });

    const scopeBanner = scope
      ? `
      <div class="hm-callout hm-callout-action">
        <div class="hm-callout-title">Recorte trazido do Dashboard: ${escapeHtml(scope.periodLabel)} · ${escapeHtml(scope.sourceLabel)} · Categoria ${escapeHtml(scope.category)}</div>
        <p>${
          scope.source === 'legado'
            ? 'Registros do Histórico legado ficam no módulo de importação/relatório mensal; não geram vendas detalhadas do aplicativo.'
            : `Exibindo ${filteredSales.length} de ${state.sales.length} venda(s) de exemplo compatíveis com o recorte.`
        } <button type="button" class="hm-link-btn" data-clear-drilldown>Mostrar todas</button> · <button type="button" class="hm-link-btn" data-nav="dashboard">Voltar ao Dashboard</button></p>
      </div>
    `
      : '';

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Vendas e reservas</h1>
            <p class="hm-page-desc">Distinção explícita entre venda concluída (competência), reserva com sinal (sem receita/lucro), caixa efetivo e valores a receber.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav-sale-mode="reserva">Nova reserva</button>
            <button type="button" class="hm-btn hm-btn-primary" data-nav-sale-mode="venda">Nova venda</button>
          </div>
        </div>

        ${scopeBanner}

        <div class="hm-two-col">
          <div class="hm-callout hm-callout-gain">
            <div class="hm-callout-title">Venda concluída (Competência ≠ Caixa · D-06)</div>
            <p>Lucro entra no mês da entrega/saída confirmada (marco proposto em D-06). Pagamentos efetivos entram no Caixa na sua própria data; saldo pendente fica em Recebíveis.</p>
          </div>
          <div class="hm-callout hm-callout-action">
            <div class="hm-callout-title">Reserva com sinal (NÃO é venda nem lucro · RF-04)</div>
            <p>O item é bloqueado como Reservado. O sinal entra no Caixa como entrada vinculada à reserva, reaproveitada na conversão em venda sem duplicar caixa.</p>
          </div>
        </div>

        <div class="hm-tabs" role="tablist" aria-label="Alternar entre vendas e reservas">
          <button type="button" role="tab" class="hm-tab" data-sales-tab="vendas" aria-selected="${state.salesTab === 'vendas'}">Vendas (${filteredSales.length})</button>
          <button type="button" role="tab" class="hm-tab" data-sales-tab="reservas" aria-selected="${state.salesTab === 'reservas'}">Reservas e sinais (${state.reservations.length})</button>
        </div>

        ${
          state.salesTab === 'vendas'
            ? `
          <section class="hm-panel" aria-labelledby="vendas-lista-titulo">
            <div class="hm-section-head">
              <h2 id="vendas-lista-titulo" class="hm-section-title">Vendas de exemplo</h2>
              <span class="hm-section-meta">Campos separados: competência, caixa efetivo e recebível em aberto</span>
            </div>

            ${
              filteredSales.length === 0
                ? `<div class="hm-panel-subtle"><p>Nenhuma venda detalhada do aplicativo corresponde ao recorte atual.</p><button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" style="margin-top:0.5rem" data-clear-drilldown>Mostrar todas as vendas</button></div>`
                : `
              <div class="hm-desktop-table hm-table-wrap">
                <table class="hm-table">
                  <thead>
                    <tr>
                      <th>Venda / Itens</th>
                      <th>Situação</th>
                      <th>Competência</th>
                      <th class="hm-num">Receita líquida</th>
                      <th class="hm-num">Pago (Caixa)</th>
                      <th class="hm-num">Recebível</th>
                      <th class="hm-num">Lucro</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filteredSales
                      .map(
                        (s) => `
                      <tr>
                        <td>
                          <strong>${escapeHtml(s.title)}</strong>
                          <div class="hm-hint">${escapeHtml(s.id)} · ${escapeHtml(s.channel)} · ${escapeHtml(s.note)}</div>
                        </td>
                        <td>${badgeHtml(s.status, s.statusTone, statusSymbol(s.statusTone))}</td>
                        <td class="hm-num">${escapeHtml(s.competenceDate)}<div class="hm-hint">Caixa: ${escapeHtml(s.paidDate)}</div></td>
                        <td class="hm-num">${formatBRL(s.netRevenueCents)}<div class="hm-hint">Bruto ${formatBRL(s.grossCents)} · Taxa ${formatBRL(s.feesCents)}</div></td>
                        <td class="hm-num">${formatBRL(s.paidNowCents + s.reusedDepositCents)}</td>
                        <td class="hm-num">${formatBRL(s.receivableCents)}<div class="hm-hint">${escapeHtml(s.receivableDue)}</div></td>
                        <td class="hm-num" style="font-weight:700">${formatBRL(s.profitCents)}</td>
                      </tr>
                    `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>

              <div class="hm-mobile-cards">
                ${filteredSales
                  .map(
                    (s) => `
                  <article class="hm-record-card">
                    <div class="hm-record-head">
                      <div>
                        <strong class="hm-record-title">${escapeHtml(s.title)}</strong>
                        <p class="hm-record-sub">${escapeHtml(s.id)} · Competência: ${escapeHtml(s.competenceDate)}</p>
                      </div>
                      ${badgeHtml(s.status, s.statusTone, statusSymbol(s.statusTone))}
                    </div>
                    <dl class="hm-dl-grid">
                      <div><dt>Receita líquida</dt><dd class="hm-num">${formatBRL(s.netRevenueCents)}</dd></div>
                      <div><dt>Pago no caixa</dt><dd class="hm-num">${formatBRL(s.paidNowCents + s.reusedDepositCents)} (${escapeHtml(s.paidDate)})</dd></div>
                      <div><dt>Recebível em aberto</dt><dd class="hm-num">${formatBRL(s.receivableCents)}</dd></div>
                      <div><dt>Lucro reconhecido</dt><dd class="hm-num">${formatBRL(s.profitCents)}</dd></div>
                    </dl>
                    <p class="hm-hint">${escapeHtml(s.note)}</p>
                  </article>
                `
                  )
                  .join('')}
              </div>
            `
            }
          </section>
        `
            : `
          <section class="hm-panel" aria-labelledby="reservas-lista-titulo">
            <div class="hm-section-head">
              <h2 id="reservas-lista-titulo" class="hm-section-title">Reservas ativas e expiradas</h2>
              <span class="hm-section-meta">Converter reaproveita o sinal sem duplicar caixa; cancelar exige decisão sobre o sinal</span>
            </div>
            <div class="hm-mobile-cards" style="display:flex">
              ${state.reservations
                .map(
                  (r) => `
                <article class="hm-record-card">
                  <div class="hm-record-head">
                    <div>
                      <strong class="hm-record-title">${escapeHtml(r.id)} · ${escapeHtml(r.itemTitle)}</strong>
                      <p class="hm-record-sub">${escapeHtml(r.customer)} · Criada em ${escapeHtml(r.createdDate)} · Validade ${escapeHtml(r.expiresDate)}</p>
                    </div>
                    ${badgeHtml(r.status, r.statusTone, statusSymbol(r.statusTone))}
                  </div>
                  <dl class="hm-dl-grid">
                    <div><dt>Valor combinado</dt><dd class="hm-num">${formatBRL(r.agreedTotalCents)}</dd></div>
                    <div><dt>Sinal recebido (Caixa)</dt><dd class="hm-num">${formatBRL(r.depositCents)} em ${escapeHtml(r.depositDate)}</dd></div>
                    <div><dt>Saldo na entrega</dt><dd class="hm-num">${formatBRL(r.balanceCents)}</dd></div>
                    <div><dt>Receita / lucro reconhecidos</dt><dd>R$ 0,00 (ainda é reserva)</dd></div>
                  </dl>
                  <p class="hm-hint">${escapeHtml(r.notes)}</p>
                  <div class="hm-actions-row">
                    <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" data-convert-res="${escapeHtml(r.id)}">Converter em venda (reaproveitar sinal)</button>
                    <button type="button" class="hm-btn hm-btn-danger hm-btn-sm" data-cancel-res="${escapeHtml(r.id)}">Cancelar / tratar sinal</button>
                  </div>
                </article>
              `
                )
                .join('')}
            </div>
          </section>
        `
        }
      </div>
    `;
  }

  function computeSaleWizardTotals() {
    const w = state.saleWizard;
    const isRes = w.mode === 'reserva';
    const grossCents = parseReaisToCents(w.grossReais) || 0;
    const discountCents = isRes ? 0 : parseReaisToCents(w.discountReais) || 0;
    const feesCents = isRes ? 0 : parseReaisToCents(w.feesReais) || 0;
    const buyerNetCents = Math.max(0, grossCents - discountCents);
    const netRevenueCents = Math.max(0, buyerNetCents - feesCents);
    const paidNowCents = parseReaisToCents(w.paidNowReais) || 0;
    const reusedCents = isRes ? 0 : w.reusedDepositCents || 0;
    const receivableOrBalanceCents = Math.max(0, buyerNetCents - paidNowCents - reusedCents);
    return { isRes, grossCents, discountCents, feesCents, buyerNetCents, netRevenueCents, paidNowCents, reusedCents, receivableOrBalanceCents };
  }

  function renderSaleWizard() {
    const simulated = renderSimulatedState('Nova venda ou reserva', 'Voltar para vendas', 'vendas');
    if (simulated) return simulated;

    const w = state.saleWizard;
    const { isRes, netRevenueCents, paidNowCents, reusedCents, receivableOrBalanceCents } = computeSaleWizardTotals();
    const selectableItems = state.inventory.filter((i) => i.availableForSale || i.id === w.itemId);
    const selectedItem = state.inventory.find((i) => i.id === w.itemId) || selectableItems[0];

    const steps = [
      { n: 1, label: 'Tipo e item' },
      { n: 2, label: 'Valores, pagamento e recebível' },
      { n: 3, label: 'Revisão de impactos' },
    ];

    let stepHtml = '';
    if (w.step === 1) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">1. Tipo de negociação e unidade</h2>
          <div class="hm-actions-row" style="margin-bottom:0.9rem" role="group" aria-label="Tipo de operação">
            <button type="button" class="hm-tab" data-sale-mode="venda" aria-pressed="${!isRes}">Venda concluída (competência)</button>
            <button type="button" class="hm-tab" data-sale-mode="reserva" aria-pressed="${isRes}">Reserva com sinal (sem lucro ainda)</button>
          </div>

          ${
            w.fromReservationId
              ? `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Convertendo reserva ${escapeHtml(w.fromReservationId)}</div>
              <p>O sinal já recebido de ${formatBRL(w.reusedDepositCents)} será vinculado a esta venda sem criar nova entrada de caixa (CA-06).</p>
            </div>
          `
              : ''
          }

          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="sale-item">Item em estoque</label>
              <select id="sale-item" class="hm-select" data-sale-field="itemId">
                ${selectableItems
                  .map(
                    (it) => `<option value="${it.id}" ${it.id === w.itemId ? 'selected' : ''}>${escapeHtml(it.sku)} — ${escapeHtml(it.model)} (${formatBRL(it.announcedPriceCents)})</option>`
                  )
                  .join('')}
              </select>
              <span class="hm-hint">Unidades já vendidas, trocadas ou descartadas ficam impedidas pelo domínio (RF-02).</span>
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-customer">Comprador (opcional)</label>
              <input id="sale-customer" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.customer)}" placeholder="Ex.: Comprador Exemplo…" data-sale-field="customer">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-channel">Canal</label>
              <input id="sale-channel" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.channel)}" placeholder="Ex.: WhatsApp, OLX, Retirada…" data-sale-field="channel">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="sale-date">${isRes ? 'Validade da reserva' : 'Data da entrega / competência (D-06)'}</label>
              <input id="sale-date" type="date" class="hm-input" value="${escapeHtml(isRes ? w.expiresDate : w.competenceDate)}" data-sale-field="${isRes ? 'expiresDate' : 'competenceDate'}">
            </div>
          </div>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="vendas">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-step="2">Avançar para valores e pagamento</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">2. Valores, pagamento efetivo e recebível</h2>
          <div class="hm-form-grid">
            <div class="hm-field">
              <label class="hm-label" for="sale-gross">${isRes ? 'Valor combinado da reserva (R$)' : 'Valor bruto da venda (R$)'}</label>
              <input id="sale-gross" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.grossReais)}" data-sale-field="grossReais">
            </div>
            ${
              isRes
                ? ''
                : `
              <div class="hm-field">
                <label class="hm-label" for="sale-discount">Desconto concedido (R$)</label>
                <input id="sale-discount" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.discountReais)}" data-sale-field="discountReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-fees">Taxas / frete suportado pelo negócio (D-05 · R$)</label>
                <input id="sale-fees" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.feesReais)}" data-sale-field="feesReais">
                <span class="hm-hint">Deduzido uma única vez da receita líquida.</span>
              </div>
            `
            }
          </div>

          <fieldset class="hm-fieldset" style="margin-top:1rem">
            <legend>${isRes ? 'Sinal (Caixa) e saldo pendente da reserva' : 'Pagamento efetivo (Caixa) e Recebível (campos próprios)'}</legend>
            <div class="hm-form-grid">
              <div class="hm-field">
                <label class="hm-label" for="sale-paid">${isRes ? 'Sinal recebido agora (entra no Caixa · R$)' : 'Pagamento recebido agora (entra no Caixa · R$)'}</label>
                <input id="sale-paid" type="text" inputmode="decimal" autocomplete="off" class="hm-input hm-num" value="${escapeHtml(w.paidNowReais)}" data-sale-field="paidNowReais">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-cash-date">Data efetiva do recebimento (Caixa)</label>
                <input id="sale-cash-date" type="date" class="hm-input" value="${escapeHtml(w.cashDate)}" data-sale-field="cashDate">
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-method">Forma de pagamento</label>
                <select id="sale-method" class="hm-select" data-sale-field="paymentMethod">
                  ${['PIX', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência']
                    .map((m) => `<option value="${m}" ${w.paymentMethod === m ? 'selected' : ''}>${m}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="sale-receivable-due">${isRes ? 'Saldo a combinar na retirada' : 'Vencimento do recebível em aberto'}</label>
                <input id="sale-receivable-due" type="date" class="hm-input" value="${escapeHtml(w.receivableDue)}" data-sale-field="receivableDue">
                <span class="hm-hint">
                  ${isRes ? 'Saldo restante da reserva:' : 'Valor a receber calculado:'}
                  <strong class="hm-num" data-live="sale-receivable">${formatBRL(receivableOrBalanceCents)}</strong>
                  ${reusedCents > 0 ? ` (já abatendo sinal de ${formatBRL(reusedCents)})` : ''}
                </span>
              </div>
            </div>
          </fieldset>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-sale-step="1">Voltar ao item</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-step="3">Revisar impactos</button>
          </div>
        </section>
      `;
    } else {
      const itemCost = selectedItem ? selectedItem.costCents : null;
      const estimatedProfit = !isRes && itemCost !== null ? netRevenueCents - itemCost : null;
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">3. Revisão antes de confirmar</h2>
          <p class="hm-page-desc" style="margin-bottom:0.85rem">
            Item: <strong>${escapeHtml(selectedItem ? selectedItem.title : 'Item selecionado')}</strong> ·
            Tipo: ${badgeHtml(isRes ? 'Reserva com sinal' : 'Venda concluída', isRes ? 'action' : 'gain', isRes ? '●' : '✓')}
          </p>

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">1. Efeito no estoque</p>
              <p class="hm-record-title">${isRes ? 'Item passa para Reservado' : 'Item passa para Vendido'}</p>
              <p class="hm-hint">${isRes ? 'Sai de disponível, permanece no físico.' : 'Saída definitiva; bloqueia nova venda.'}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">2. Competência e lucro</p>
              <p class="hm-kpi-value hm-num">${isRes ? 'R$ 0,00 (não reconhece)' : formatBRL(netRevenueCents)}</p>
              <p class="hm-hint">${isRes ? 'Reserva nunca entra como receita/lucro.' : `Lucro ilustrativo: ${formatBRL(estimatedProfit)} · Competência ${escapeHtml(formatDateBr(w.competenceDate))}`}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">3. Caixa efetivo agora</p>
              <p class="hm-kpi-value hm-kpi-value-gain hm-num">${formatBRL(paidNowCents)}</p>
              <p class="hm-hint">Data do caixa: ${escapeHtml(formatDateBr(w.cashDate))} · ${escapeHtml(w.paymentMethod)}${reusedCents > 0 ? ` · Sinal prévio ${formatBRL(reusedCents)} não duplicado` : ''}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">4. ${isRes ? 'Saldo da reserva' : 'Recebível em aberto'}</p>
              <p class="hm-kpi-value hm-num">${formatBRL(receivableOrBalanceCents)}</p>
              <p class="hm-hint">${receivableOrBalanceCents === 0 ? 'Quitado integralmente.' : `Previsto para ${escapeHtml(formatDateBr(w.receivableDue))}. Pagamento futuro não duplica receita.`}</p>
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-sale-step="2">Voltar aos valores</button>
            <button type="button" class="hm-btn hm-btn-primary" data-sale-confirm>${isRes ? 'Confirmar reserva (simulação)' : 'Confirmar venda (simulação)'}</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">${isRes ? 'Nova reserva com sinal' : 'Nova venda'}</h1>
            <p class="hm-page-desc">Separa claramente competência da entrega, caixa efetivo e saldo a receber (RF-04 / RF-05 / D-06).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="vendas">Voltar para vendas</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da negociação">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-sale-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 3 · TROCAS (P1-2: volta pendente, paga e recebida + D-07)
  // =========================================================================
  function renderTrades() {
    const simulated = renderSimulatedState('Trocas e rastreabilidade', 'Registrar nova troca', 'troca-nova');
    if (simulated) return simulated;

    const activeTrade = state.trades.find((t) => t.id === state.selectedTradeId) || state.trades[0];
    const sumReceivedAgreed = activeTrade.received.reduce((acc, r) => acc + (r.agreedValueCents || 0), 0);
    const totalDeliveredCost = activeTrade.delivered.reduce((acc, d) => acc + (d.costCents || 0), 0);
    const bootInfo = describeTradeBoot(activeTrade);

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Trocas e rastreabilidade de origem</h1>
            <p class="hm-page-desc">Compare o cenário 1:1 (regra confirmada em D-07) e a troca múltipla (GPU + fonte por GPU + fonte + R$ 550), com rastreio da aquisição até a revenda.</p>
          </div>
          <div class="hm-actions-row">
            <button type="button" class="hm-btn hm-btn-primary" data-nav="troca-nova">Nova troca</button>
          </div>
        </div>

        <div class="hm-tabs" role="tablist" aria-label="Exemplos de trocas">
          ${state.trades
            .map(
              (t) => `
            <button type="button" role="tab" class="hm-tab" data-select-trade="${escapeHtml(t.id)}" aria-selected="${activeTrade.id === t.id}">
              ${escapeHtml(t.id === 'TR-2026-01' ? 'Exemplo 1:1 (confirmado)' : t.id === 'TR-2026-02' ? 'Exemplo múltiplo · GPU + Fonte + R$ 550 (D-07)' : t.title)}
            </button>
          `
            )
            .join('')}
        </div>

        ${
          activeTrade.kind === 'multipla'
            ? `
          <div class="hm-callout hm-callout-attention">
            <div class="hm-callout-title">Decisão D-07 pendente para trocas múltiplas — regra NÃO assumida neste protótipo</div>
            <p>Quando mais de uma unidade entra na troca (GPU + fonte por GPU + fonte + R$ 550,00), o rateio do custo de origem, a divisão da volta e o reconhecimento do lucro em revendas de meses diferentes dependem da aprovação de Cássio em D-07. O protótipo exibe os valores acordados e o estado da volta sem calcular nem assumir fórmula de lucro intermediário.</p>
          </div>
        `
            : `
          <div class="hm-callout hm-callout-gain">
            <div class="hm-callout-title">Troca 1:1 confirmada em D-07 (CA-51)</div>
            <p>A volta efetivamente recebida abate a recuperação de capital na data efetiva. O lucro entra uma única vez no mês da revenda da unidade recebida.</p>
          </div>
        `
        }

        <section class="hm-panel" aria-labelledby="trade-detalhe-titulo">
          <div class="hm-section-head">
            <div>
              <h2 id="trade-detalhe-titulo" class="hm-section-title">${escapeHtml(activeTrade.title)}</h2>
              <p class="hm-section-meta">${escapeHtml(activeTrade.id)} · Data: ${escapeHtml(activeTrade.date)} · ${escapeHtml(activeTrade.counterparty)}</p>
            </div>
            ${badgeHtml(activeTrade.status, activeTrade.statusTone, statusSymbol(activeTrade.statusTone))}
          </div>

          <div class="hm-two-col" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <h3 class="hm-section-title" style="font-size:0.9rem;margin-bottom:0.5rem">Peças entregues (saída)</h3>
              <ul class="hm-timeline">
                ${activeTrade.delivered
                  .map(
                    (d) => `
                  <li class="hm-timeline-item">
                    <strong>${escapeHtml(d.name)}</strong>
                    <span class="hm-hint"><span translate="no">${escapeHtml(d.sku)}</span> · Origem: ${escapeHtml(d.origin)} · Custo atribuído: ${formatBRL(d.costCents)}</span>
                  </li>
                `
                  )
                  .join('')}
              </ul>
              <p class="hm-hint" style="margin-top:0.5rem">Custo combinado entregue: <strong class="hm-num">${formatBRL(totalDeliveredCost)}</strong></p>
            </div>

            <div class="hm-panel-subtle">
              <h3 class="hm-section-title" style="font-size:0.9rem;margin-bottom:0.5rem">Peças recebidas (entrada) + volta</h3>
              <ul class="hm-timeline">
                ${activeTrade.received
                  .map(
                    (r) => `
                  <li class="hm-timeline-item" style="border-left-color:var(--hm-gain)">
                    <strong>${escapeHtml(r.name)}</strong>
                    <span class="hm-hint"><span translate="no">${escapeHtml(r.sku)}</span> · ${escapeHtml(r.condition)} · Valor acordado: ${formatBRL(r.agreedValueCents)}</span>
                    <span class="hm-hint">Situação atual: ${escapeHtml(r.currentStatus)}</span>
                  </li>
                `
                  )
                  .join('')}
              </ul>
              <p class="hm-hint" style="margin-top:0.5rem">
                ${escapeHtml(bootInfo.summaryLine)} ·
                Conferência recebidos + volta a receber: <strong class="hm-num">${formatBRL(sumReceivedAgreed + bootInfo.reconciliationRecvAdd)}</strong>
                ${bootInfo.reconciliationDelivAdd > 0 ? ` (saída + volta a pagar: ${formatBRL(totalDeliveredCost + bootInfo.reconciliationDelivAdd)})` : ''}
              </p>
            </div>
          </div>

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Efeito efetivo no Caixa</p>
              <p class="hm-kpi-value ${bootInfo.cashToneClass} hm-num">${escapeHtml(bootInfo.cashLabel)}</p>
              <p class="hm-hint">${escapeHtml(bootInfo.cashHint)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Saldo pendente da volta (D-07 / D-22)</p>
              <p class="hm-kpi-value ${activeTrade.bootStatus === 'pendente' ? 'hm-kpi-value-attention' : ''} hm-num">${escapeHtml(bootInfo.pendingLabel)}</p>
              <p class="hm-hint">${escapeHtml(bootInfo.pendingHint)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Rateio e reconhecimento de lucro</p>
              <p class="hm-kpi-value ${activeTrade.kind === 'multipla' ? 'hm-kpi-value-attention' : ''}">${activeTrade.kind === 'multipla' ? 'Pendente (D-07)' : 'No mês da revenda'}</p>
              <p class="hm-hint">${escapeHtml(activeTrade.profitRuleText)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Lote de origem preservado</p>
              <p class="hm-record-title">${escapeHtml(activeTrade.originBatchId)}</p>
              <button type="button" class="hm-link-btn" data-open-acq="${escapeHtml(activeTrade.originBatchId)}">Abrir aquisição de origem</button>
            </div>
          </div>

          <h3 class="hm-section-title" style="font-size:0.95rem;margin-bottom:0.65rem">Rastreabilidade: origem → troca → revenda</h3>
          <div class="hm-lineage-flow">
            ${activeTrade.resaleTrace
              .map(
                (node, i) => `
              ${i > 0 ? '<div class="hm-lineage-connector" aria-hidden="true">Vínculo de origem preservado</div>' : ''}
              <div class="hm-lineage-node">
                <div class="hm-record-head">
                  <strong>${escapeHtml(node.label)}</strong>
                  ${badgeHtml(node.step, i === activeTrade.resaleTrace.length - 1 ? 'action' : 'neutral')}
                </div>
                <p class="hm-hint" style="color:var(--hm-text-secondary)">${escapeHtml(node.detail)}</p>
              </div>
            `
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
  }

  function renderTradeWizard() {
    const simulated = renderSimulatedState('Nova troca', 'Voltar para trocas', 'trocas');
    if (simulated) return simulated;

    const w = state.tradeWizard;
    const isMultipleReceived = w.received.length > 1;
    const deliveredCostSum = w.delivered.reduce((acc, d) => acc + (d.costCents || 0), 0);
    const receivedAgreedSum = w.received.reduce((acc, r) => acc + (parseReaisToCents(r.agreedReais) || 0), 0);
    const bootCents = w.bootDirection === 'nenhuma' ? 0 : parseReaisToCents(w.bootReais) || 0;
    const missingLiquidatedDate = isTradeBootDateMissing(w);
    const previewBoot = describeTradeBoot({
      bootDirection: w.bootDirection,
      bootStatus: w.bootDirection === 'nenhuma' ? 'nenhuma' : w.bootStatus,
      bootCents,
      bootCashDate: w.bootStatus === 'liquidada' ? w.bootDate : null,
      bootDueDate: w.bootStatus === 'pendente' ? w.bootDueDate : null,
      date: w.date,
    });

    const steps = [
      { n: 1, label: 'Peças entregues' },
      { n: 2, label: 'Peças recebidas e volta' },
      { n: 3, label: 'Conferência e revisão' },
    ];

    let stepHtml = '';
    if (w.step === 1) {
      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title" tabindex="-1" data-step-heading>1. Peças entregues (saída do estoque)</h2>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-preset="1:1">Carregar exemplo 1:1</button>
              <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-preset="multipla">Carregar GPU + Fonte → GPU + Fonte + R$ 550</button>
            </div>
          </div>

          <div class="hm-form-grid" style="margin-bottom:0.85rem">
            <div class="hm-field">
              <label class="hm-label" for="trade-date">Data da troca</label>
              <input id="trade-date" type="date" class="hm-input" value="${escapeHtml(w.date)}" data-trade-field="date">
            </div>
            <div class="hm-field">
              <label class="hm-label" for="trade-cp">Contraparte (opcional)</label>
              <input id="trade-cp" type="text" autocomplete="off" class="hm-input" value="${escapeHtml(w.counterparty)}" data-trade-field="counterparty">
            </div>
          </div>

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.85rem">
            ${w.delivered
              .map(
                (d) => `
              <div class="hm-panel-subtle">
                <div class="hm-record-head">
                  <strong>${escapeHtml(d.name)}</strong>
                  ${badgeHtml(`Origem: ${d.origin}`, 'action', '●')}
                </div>
                <p class="hm-hint"><span translate="no">${escapeHtml(d.sku)}</span> · Custo atribuído: ${formatBRL(d.costCents)}</p>
              </div>
            `
              )
              .join('')}
          </div>

          <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
            <div class="hm-callout-title">Escopo de origem na primeira entrega (RF-06 / D-07 / D-22)</div>
            <p>Todas as peças entregues deste exemplo pertencem ao lote AQ-2026-04. Quando houver itens de lotes diferentes, a alocação por origem exigirá confirmação explícita sem atribuir 100% do mesmo ativo a mais de um lote.</p>
          </div>

          <div class="hm-actions-row" style="justify-content:flex-end">
            <button type="button" class="hm-btn hm-btn-subtle" data-nav="trocas">Cancelar</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-step="2">Avançar para peças recebidas</button>
          </div>
        </section>
      `;
    } else if (w.step === 2) {
      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title" tabindex="-1" data-step-heading>2. Peças recebidas e volta em dinheiro</h2>
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-add-recv>Adicionar peça recebida</button>
          </div>

          <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
            ${w.received
              .map(
                (r, idx) => `
              <div class="hm-panel-subtle">
                <div class="hm-record-head" style="margin-bottom:0.45rem">
                  <strong>Peça recebida ${idx + 1}</strong>
                  ${w.received.length > 1 ? `<button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-trade-remove-recv="${idx}">Remover</button>` : ''}
                </div>
                <div class="hm-form-grid">
                  <div class="hm-field">
                    <label class="hm-label" for="trecv-name-${idx}">Descrição / modelo</label>
                    <input id="trecv-name-${idx}" type="text" class="hm-input" value="${escapeHtml(r.name)}" data-trecv-idx="${idx}" data-trecv-field="name">
                  </div>
                  <div class="hm-field">
                    <label class="hm-label" for="trecv-val-${idx}">Valor acordado de conferência (R$)</label>
                    <input id="trecv-val-${idx}" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(r.agreedReais)}" data-trecv-idx="${idx}" data-trecv-field="agreedReais">
                  </div>
                </div>
              </div>
            `
              )
              .join('')}
          </div>

          <fieldset class="hm-fieldset">
            <legend>Volta monetária e despesas da troca</legend>
            <div class="hm-form-grid">
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-dir">Direção da volta</label>
                <select id="trade-boot-dir" class="hm-select" data-trade-field="bootDirection">
                  <option value="recebida" ${w.bootDirection === 'recebida' ? 'selected' : ''}>Volta recebida (entra no caixa quando liquidada)</option>
                  <option value="paga" ${w.bootDirection === 'paga' ? 'selected' : ''}>Volta paga (sai do caixa quando liquidada)</option>
                  <option value="nenhuma" ${w.bootDirection === 'nenhuma' ? 'selected' : ''}>Sem volta (R$ 0,00)</option>
                </select>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-val">Valor da volta (R$)</label>
                <input id="trade-boot-val" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(w.bootReais)}" data-trade-field="bootReais" ${w.bootDirection === 'nenhuma' ? 'disabled' : ''}>
              </div>
              <div class="hm-field">
                <label class="hm-label" for="trade-boot-status">Situação da volta (D-07 / D-22)</label>
                <select id="trade-boot-status" class="hm-select" data-trade-field="bootStatus" ${w.bootDirection === 'nenhuma' ? 'disabled' : ''}>
                  <option value="liquidada" ${w.bootStatus === 'liquidada' ? 'selected' : ''}>Liquidada no caixa na data efetiva</option>
                  <option value="pendente" ${w.bootStatus === 'pendente' ? 'selected' : ''}>Pendente (fica em a receber / a pagar)</option>
                </select>
              </div>
              ${
                w.bootDirection !== 'nenhuma'
                  ? w.bootStatus === 'pendente'
                    ? `
                  <div class="hm-field">
                    <label class="hm-label" for="trade-boot-due">Previsão de liquidação da volta</label>
                    <input id="trade-boot-due" type="date" class="hm-input" value="${escapeHtml(w.bootDueDate)}" data-trade-field="bootDueDate">
                  </div>
                `
                    : `
                  <div class="hm-field">
                    <label class="hm-label" for="trade-boot-date">Data efetiva do caixa (volta · obrigatória se liquidada)</label>
                    <input id="trade-boot-date" type="date" class="hm-input" value="${escapeHtml(w.bootDate)}" data-trade-field="bootDate">
                    <span class="hm-error-text" data-live="trade-boot-date-error" ${missingLiquidatedDate ? '' : 'hidden'}>Informe a data efetiva do caixa ou altere a situação da volta para Pendente (D-22).</span>
                  </div>
                `
                  : ''
              }
              <div class="hm-field">
                <label class="hm-label" for="trade-exp">Despesas da troca (frete/taxa · D-05 · R$)</label>
                <input id="trade-exp" type="text" inputmode="decimal" class="hm-input hm-num" value="${escapeHtml(w.expensesReais)}" data-trade-field="expensesReais">
              </div>
            </div>
          </fieldset>

          <div class="hm-actions-row" style="margin-top:1rem;justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-trade-step="1">Voltar às entregues</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-step="3">Revisar troca</button>
          </div>
        </section>
      `;
    } else {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">3. Conferência atômica e revisão antes de confirmar</h2>

          ${
            isMultipleReceived
              ? `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Troca com ${w.received.length} unidades recebidas — Decisão D-07 pendente</div>
              <p>O rateio do custo de origem (${formatBRL(deliveredCostSum)}) e da volta (${formatBRL(bootCents)}) entre as peças recebidas e o lucro em revendas de meses diferentes não são calculados nem assumidos neste protótipo.</p>
            </div>
          `
              : `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Troca 1:1 — regra confirmada em D-07</div>
              <p>A volta efetivamente liquidada afeta o caixa e a recuperação na data efetiva; o lucro final entra uma única vez no mês da revenda da peça recebida.</p>
            </div>
          `
          }

          ${
            missingLiquidatedDate
              ? `
            <div class="hm-callout hm-callout-loss" role="alert" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Data efetiva do caixa obrigatória para volta liquidada (D-22)</div>
              <p>A volta de ${formatBRL(bootCents)} está marcada como liquidada, mas sem data efetiva preenchida. Volte à etapa 2 para informar a data real do caixa ou altere a volta para Pendente (sem lançamento no caixa).</p>
              <div class="hm-actions-row" style="margin-top:0.4rem">
                <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-trade-set-pending>Preservar volta como pendente (sem caixa)</button>
              </div>
            </div>
          `
              : ''
          }

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Ativos entregues (custo)</p>
              <p class="hm-kpi-value hm-num">${formatBRL(deliveredCostSum)}</p>
              <p class="hm-hint">${w.delivered.length} peça(s) saem do estoque</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Conferência de contrapartida</p>
              <p class="hm-kpi-value hm-num">${formatBRL(receivedAgreedSum + previewBoot.reconciliationRecvAdd)}</p>
              <p class="hm-hint">Recebidos (${formatBRL(receivedAgreedSum)})${previewBoot.reconciliationRecvAdd > 0 ? ` + volta a receber (${formatBRL(bootCents)})` : previewBoot.reconciliationDelivAdd > 0 ? ` · volta a pagar (${formatBRL(bootCents)})` : ''}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Efeito efetivo no Caixa</p>
              <p class="hm-kpi-value ${previewBoot.cashToneClass} hm-num">${escapeHtml(previewBoot.cashLabel)}</p>
              <p class="hm-hint">${escapeHtml(previewBoot.cashHint)}</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Saldo pendente da volta</p>
              <p class="hm-kpi-value ${(w.bootStatus === 'pendente' || missingLiquidatedDate) && w.bootDirection !== 'nenhuma' ? 'hm-kpi-value-attention' : ''} hm-num">${escapeHtml(previewBoot.pendingLabel)}</p>
              <p class="hm-hint">${escapeHtml(previewBoot.pendingHint)}</p>
            </div>
          </div>

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-trade-step="2">Voltar às recebidas</button>
            <button type="button" class="hm-btn hm-btn-primary" data-trade-confirm ${missingLiquidatedDate ? 'disabled' : ''}>Confirmar troca (simulação)</button>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Nova troca</h1>
            <p class="hm-page-desc">Negociação única com peças dos dois lados, volta monetária separada e rastreabilidade até a revenda (RF-06).</p>
          </div>
          <button type="button" class="hm-btn hm-btn-subtle" data-nav="trocas">Voltar para trocas</button>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da troca">
          ${steps
            .map((s) => {
              const cls = s.n === w.step ? 'hm-step-active' : s.n < w.step ? 'hm-step-done' : '';
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-trade-step="${s.n}" ${s.n === w.step ? 'aria-current="step"' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // =========================================================================
  // JORNADA 4 · IMPORTAÇÃO ASSISTIDA XLSX/CSV (P1-1: origem estrita + reimportação)
  // =========================================================================
  function renderImportWizard() {
    const simulated = renderSimulatedState('Importar dados (XLSX/CSV)', 'Voltar ao dashboard', 'dashboard');
    if (simulated) return simulated;

    const compatibleFiles = getCompatibleImportFiles();
    const activeFiles = getActiveImportFiles();
    const hasOrigin = activeFiles.length > 0;
    const activeFileIds = new Set(activeFiles.map((f) => f.id));
    const activeRows = getActiveImportRows();
    const activePatrimony = getActivePatrimonySnapshots();

    const selectedRows = activeRows.filter((r) => r.selected && isRowSelectableForImport(r));
    const alreadyCommittedRows = activeRows.filter((r) => Boolean(r.committedBatchId) || r.issueType === 'duplicate_exact');
    const selectedPatrimony = activePatrimony.filter((p) => p.include && !p.committedBatchId);
    const alreadyCommittedPatrimony = activePatrimony.filter((p) => Boolean(p.committedBatchId));

    const steps = [
      { n: 1, label: 'Origem' },
      { n: 2, label: 'Mapeamento' },
      { n: 3, label: 'Prévia e correção' },
      { n: 4, label: 'Confirmação seletiva' },
      { n: 5, label: 'Resultado' },
    ];

    let stepHtml = '';
    if (state.importStep === 1) {
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">1. Seleção da origem e do tipo de importação</h2>
          <p class="hm-page-desc" style="margin-bottom:0.85rem">O arquivo original permanece intacto. Macros, fórmulas arbitrárias e conteúdo ativo nunca são executados (RF-10 / CA-34).</p>

          <fieldset class="hm-fieldset" style="margin-bottom:0.95rem">
            <legend>O que deseja importar?</legend>
            <div class="hm-actions-row">
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="vendas" data-imp-mode ${state.importMode === 'vendas' ? 'checked' : ''}>
                <span>Vendas históricas (planilhas mensais XLSX/CSV)</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="estoque" data-imp-mode ${state.importMode === 'estoque' ? 'checked' : ''}>
                <span>Estoque inicial (CSV / unidades ativas)</span>
              </label>
              <label class="hm-check-label">
                <input type="radio" name="imp-mode" value="patrimonio" data-imp-mode ${state.importMode === 'patrimonio' ? 'checked' : ''}>
                <span>Patrimônio histórico (opcional · D-17 / D-23)</span>
              </label>
            </div>
          </fieldset>

          <div class="hm-panel-subtle" style="margin-bottom:0.9rem">
            <p class="hm-label" style="margin-bottom:0.45rem">Arquivos sintéticos compatíveis com o modo selecionado (${activeFiles.length} selecionado(s))</p>
            <div class="hm-mobile-cards" style="display:flex">
              ${compatibleFiles
                .map((f) => {
                  const checked = activeFileIds.has(f.id);
                  const committedInFile =
                    f.mode === 'patrimonio'
                      ? state.patrimonySnapshots.filter((p) => p.fileId === f.id && p.committedBatchId).length
                      : state.importRows.filter((r) => r.fileId === f.id && r.committedBatchId).length;
                  return `
                  <label class="hm-check-label hm-panel" style="padding:0.65rem 0.85rem;justify-content:flex-start;align-items:flex-start">
                    <input type="checkbox" data-imp-file="${f.id}" ${checked ? 'checked' : ''} style="margin-top:0.2rem">
                    <div>
                      <strong>${escapeHtml(f.name)}</strong>
                      <div class="hm-hint">Aba: ${escapeHtml(f.sheet)} · Cabeçalho linha ${f.headerRow}${f.totalRow ? ` · TOTAL linha ${f.totalRow}` : ''} · ${escapeHtml(f.detectedPeriod)} · ${f.rowsCount} registro(s)${committedInFile > 0 ? ` (${committedInFile} já efetivado(s) nesta sessão/histórico)` : ''}</div>
                    </div>
                  </label>
                `;
                })
                .join('')}
            </div>
          </div>

          ${
            !hasOrigin
              ? `
            <div class="hm-callout hm-callout-loss" role="alert" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Nenhuma origem selecionada</div>
              <p>Selecione ao menos um arquivo compatível acima para liberar o mapeamento, a prévia e a confirmação seletiva (CA-25).</p>
            </div>
          `
              : ''
          }

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-future-feature="Upload real de arquivos XLSX/CSV" data-future-stage="MIG-01" data-future-desc="A leitura local/privada de arquivos reais com validação de tamanho, tipo e sanitização será implementada em MIG-01.">Selecionar arquivo do computador (MIG-01)</button>
            <button type="button" class="hm-btn hm-btn-primary" data-imp-step="2" ${hasOrigin ? '' : 'disabled'}>Avançar para mapeamento</button>
          </div>
        </section>
      `;
    } else if (!hasOrigin && state.importStep < 5) {
      stepHtml = `
        <section class="hm-panel">
          <div class="hm-callout hm-callout-loss" role="alert">
            <div class="hm-callout-title">Nenhuma origem selecionada</div>
            <p>Não há arquivos marcados para o modo atual. Volte à etapa 1 e selecione ao menos uma origem antes de prosseguir.</p>
          </div>
          <div class="hm-actions-row" style="margin-top:0.9rem">
            <button type="button" class="hm-btn hm-btn-primary" data-imp-step="1">Voltar à seleção de origem</button>
          </div>
        </section>
      `;
    } else if (state.importStep === 2) {
      const activeExpenses = DATA.importSample.variableExpensesDetected.filter((ex) => activeFileIds.has(ex.fileId));
      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">2. Mapeamento semântico e período sugerido</h2>
          <p class="hm-hint" style="margin-bottom:0.75rem">Origens selecionadas: <strong>${escapeHtml(activeFiles.map((f) => f.name).join(', '))}</strong></p>

          ${
            state.importMode === 'patrimonio'
              ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Layout patrimonial opcional detectado (RF-10.5 · D-17 / D-23)</div>
              <p>A aba “Histórico Mensal” será conciliada com “Matriz por Categorias” sem somar o agregado “Dinheiro + Estoque” duas vezes. Linhas de template vazias serão excluídas e projeções separadas de saldos reais.</p>
            </div>
          `
              : state.importMode === 'estoque'
                ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Fluxo separado de estoque inicial (RF-10.4 / CA-31)</div>
              <p>Cria unidades físicas reais com identidade individual a partir de ${escapeHtml(activeFiles.map((f) => f.name).join(', '))}. Datas e custos desconhecidos permanecem sinalizados como ausentes.</p>
            </div>
          `
                : `
            <div class="hm-callout hm-callout-attention" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Cenário histórico: mês conhecido, data exata e recebimento ausentes (CA-29)</div>
              <p>Períodos sugeridos das origens selecionadas: ${escapeHtml(activeFiles.map((f) => f.detectedPeriod).join(' · '))}. Nenhuma data exata será inventada e nenhum lançamento de caixa será criado automaticamente.</p>
            </div>

            <div class="hm-table-wrap" style="margin-bottom:0.9rem">
              <table class="hm-table">
                <thead>
                  <tr>
                    <th>Coluna na planilha</th>
                    <th>Destino no Hardware Manager</th>
                    <th>Regra de validação</th>
                  </tr>
                </thead>
                <tbody>
                  <tr><td>B — Produto Vendido</td><td>Descrição histórica original</td><td>Preserva original (inclusive se armazenado como número)</td></tr>
                  <tr><td>C — Custo Unitário</td><td>Custo unitário informado</td><td>Zero explícito exige confirmação; vazio = desconhecido</td></tr>
                  <tr><td>D — Quantidade Vendida</td><td>Quantidade</td><td>Vazio ≠ 0 e ≠ 1; exige revisão manual</td></tr>
                  <tr><td>E / G — Totais por Item</td><td>Conferência independente</td><td>Recalcula C×D e D×F; divergência abre alerta</td></tr>
                  <tr><td>Nome do arquivo</td><td>Competência mensal</td><td>Granularidade mês; não entra em giro nem caixa</td></tr>
                  <tr><td>TOTAL / RELATÓRIO FINAL</td><td>Reconciliação apenas</td><td>Excluídos da lista transacional (linhas ${activeFiles.map((f) => f.totalRow).filter(Boolean).join(' e ')})</td></tr>
                </tbody>
              </table>
            </div>

            ${
              activeExpenses.length > 0
                ? `
              <div class="hm-panel-subtle" style="margin-bottom:0.9rem">
                <strong class="hm-record-title">Custos variáveis detectados nas origens selecionadas (conferência D-18)</strong>
                ${activeExpenses
                  .map(
                    (ex) => `
                  <p class="hm-hint" style="margin-top:0.35rem;color:var(--hm-text-secondary)">
                    ${escapeHtml(ex.name)}: ${escapeHtml(ex.percentInformed)} sobre ${formatBRL(ex.baseCents)} = <strong class="hm-num">${formatBRL(ex.valueCents)}</strong> — ${escapeHtml(ex.note)}
                  </p>
                `
                  )
                  .join('')}
              </div>
            `
                : ''
            }
          `
          }

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="1">Voltar à origem</button>
            <button type="button" class="hm-btn hm-btn-primary" data-imp-step="3">Abrir prévia editável</button>
          </div>
        </section>
      `;
    } else if (state.importStep === 3) {
      if (state.importMode === 'patrimonio') {
        stepHtml = `
          <section class="hm-panel">
            <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.65rem">3. Prévia patrimonial (área de preparação)</h2>
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Origens selecionadas: ${escapeHtml(activeFiles.map((f) => f.name).join(', '))}</div>
              <p>Escolha quais fotografias reais importar. Projeções aparecem marcadas separadamente e bens pessoais nunca entram como estoque de revenda (D-17/D-23).</p>
            </div>

            <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
              ${activePatrimony
                .map((p) => {
                  const committed = Boolean(p.committedBatchId);
                  return `
                  <article class="hm-record-card">
                    <div class="hm-record-head">
                      <label class="hm-check-label" style="min-height:36px">
                        <input type="checkbox" data-pat-toggle="${p.id}" ${p.include && !committed ? 'checked' : ''} ${committed ? 'disabled' : ''}>
                        <strong>${escapeHtml(p.period)}</strong>
                      </label>
                      ${
                        committed
                          ? badgeHtml(`Já importada (${p.committedBatchId})`, 'loss', '×')
                          : badgeHtml(p.nature, p.nature.startsWith('Real') ? 'gain' : 'attention', p.nature.startsWith('Real') ? '✓' : '!')
                      }
                    </div>
                    <dl class="hm-dl-grid">
                      <div><dt>Dinheiro + Estoque conciliado</dt><dd class="hm-num">${formatBRL(p.cashAndStockTotalCents)}</dd></div>
                      <div><dt>Caixa / Estoque detalhados</dt><dd class="hm-num">${formatBRL(p.cashCents)} / ${formatBRL(p.stockCostCents)}</dd></div>
                      <div><dt>Bens pessoais (fora da empresa)</dt><dd class="hm-num">${formatBRL(p.personalAssetsCents)}</dd></div>
                    </dl>
                    <p class="hm-hint">${escapeHtml(p.personalDetail)}</p>
                  </article>
                `;
                })
                .join('')}
            </div>

            <div class="hm-actions-row" style="justify-content:space-between">
              <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="2">Voltar ao mapeamento</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-step="4">Revisar confirmação seletiva (${selectedPatrimony.length})</button>
            </div>
          </section>
        `;
      } else {
        const filteredRows = activeRows.filter((r) => {
          const isDup = Boolean(r.committedBatchId) || r.issueType === 'duplicate_exact';
          const isConflict = r.isSimilarConflict && r.conflictAction === 'pendente';
          if (state.importFilter === 'todas') return true;
          if (state.importFilter === 'prontas') return !isDup && !isConflict && isRowSelectableForImport(r);
          if (state.importFilter === 'alertas') return !isDup && ['zero_cost', 'missing_fields', 'divergence'].includes(r.issueType);
          if (state.importFilter === 'conflitos') return isDup || r.isSimilarConflict;
          return true;
        });

        stepHtml = `
          <section class="hm-panel">
            <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.65rem">3. Prévia editável e seleção de linhas</h2>
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.85rem">
              <div class="hm-callout-title">Área temporária de preparação — origens: ${escapeHtml(activeFiles.map((f) => f.name).join(', '))}</div>
              <p>Produção intacta até o aceite. Zero explícito (R$ 0,00) aparece distinto de ausência (vazio). Conflitos e linhas já efetivadas na sessão exigem tratamento explícito ou bloqueio idempotente (CA-27/28).</p>
            </div>

            <div class="hm-actions-row" style="margin-bottom:0.85rem" role="group" aria-label="Filtrar linhas da prévia">
              ${[
                ['todas', `Todas (${activeRows.length})`],
                ['prontas', 'Prontas'],
                ['alertas', 'Zero, ausência e divergência'],
                ['conflitos', `Duplicidades e conflitos (${alreadyCommittedRows.length + activeRows.filter((r) => r.isSimilarConflict && !r.committedBatchId).length})`],
              ]
                .map(([k, label]) => `<button type="button" class="hm-tab" data-imp-filter="${k}" aria-pressed="${state.importFilter === k}">${escapeHtml(label)}</button>`)
                .join('')}
            </div>

            <div class="hm-mobile-cards" style="display:flex;margin-bottom:0.9rem">
              ${filteredRows
                .map((r) => {
                  const isCommittedDup = Boolean(r.committedBatchId);
                  const isUnresolvedConflict = r.isSimilarConflict && r.conflictAction === 'pendente';
                  const canSelect = isRowSelectableForImport(r);
                  const badgeText = isCommittedDup
                    ? `Duplicata bloqueada (${r.committedBatchId})`
                    : isUnresolvedConflict
                      ? 'Conflito · Decisão obrigatória'
                      : r.issueLabel;
                  const tone = isCommittedDup || isUnresolvedConflict ? 'loss' : canSelect ? 'gain' : 'attention';
                  const costLabel =
                    r.unitCostCents === null
                      ? 'Ausente (vazio ≠ zero)'
                      : r.unitCostCents === 0
                        ? r.zeroCostConfirmed
                          ? 'R$ 0,00 (zero confirmado)'
                          : 'R$ 0,00 (zero explícito · confirmar)'
                        : formatBRL(r.unitCostCents);
                  const qtyLabel = r.quantity === null ? 'Ausente (vazio ≠ 0/1)' : `${r.quantity} un.`;

                  return `
                  <article class="hm-record-card">
                    <div class="hm-record-head">
                      <label class="hm-check-label" style="min-height:36px">
                        <input
                          type="checkbox"
                          data-imp-select-row="${r.id}"
                          ${r.selected && canSelect ? 'checked' : ''}
                          ${canSelect ? '' : 'disabled'}
                        >
                        <strong class="hm-record-title">${escapeHtml(r.normalizedProduct)}</strong>
                      </label>
                      ${badgeHtml(badgeText, tone, statusSymbol(tone))}
                    </div>

                    <p class="hm-record-sub"><span translate="no">${escapeHtml(r.id)}</span> · ${escapeHtml(r.sourceRef)} · Competência: ${escapeHtml(r.competence)}</p>

                    <dl class="hm-dl-grid">
                      <div><dt>Custo unitário</dt><dd class="hm-num">${escapeHtml(costLabel)}</dd></div>
                      <div><dt>Quantidade</dt><dd class="hm-num">${escapeHtml(qtyLabel)}</dd></div>
                      <div><dt>Preço unitário</dt><dd class="hm-num">${formatBRL(r.unitPriceCents)}</dd></div>
                      <div><dt>Data exata / Caixa</dt><dd>${r.exactDate ? `${escapeHtml(r.exactDate)} · sem caixa` : 'Ausentes (não cria caixa)'}</dd></div>
                    </dl>

                    <p class="hm-hint" style="color:var(--hm-text-secondary)">${
                      isCommittedDup
                        ? `Linha já efetivada no lote ${escapeHtml(r.committedBatchId)}. Reimportar o mesmo arquivo nesta sessão não duplica registros (CA-27).`
                        : escapeHtml(r.issueDetail)
                    }</p>

                    <div class="hm-actions-row">
                      <span class="hm-pill">Classificação: ${escapeHtml(r.classification)}</span>
                      ${
                        r.linkedTargetLabel
                          ? `<span class="hm-pill">Alvo do vínculo: ${escapeHtml(r.linkedTargetLabel)} (sem nova venda)</span>`
                          : ''
                      }
                      ${
                        !isCommittedDup
                          ? `<button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-edit-row="${r.id}">Corrigir / classificar</button>`
                          : ''
                      }
                      ${
                        !isCommittedDup && r.classification === 'Operação em andamento' && !r.linkedTargetId && r.suggestedTargetId
                          ? `<button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-link-open="${r.id}">Vincular à aquisição aberta (${escapeHtml(r.suggestedTargetId)})</button>`
                          : ''
                      }
                      ${
                        !isCommittedDup && isUnresolvedConflict
                          ? `
                        <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-conflict="${r.id}" data-conflict-choice="vincular">Vincular existente (${escapeHtml(r.suggestedTargetId || 'alvo')})</button>
                        <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-imp-conflict="${r.id}" data-conflict-choice="distinta">Importar como distinta</button>
                        <button type="button" class="hm-btn hm-btn-ghost hm-btn-sm" data-imp-conflict="${r.id}" data-conflict-choice="ignorar">Ignorar conflito</button>
                      `
                          : ''
                      }
                    </div>
                  </article>
                `;
                })
                .join('')}
            </div>

            <div class="hm-actions-row" style="justify-content:space-between">
              <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="2">Voltar ao mapeamento</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-step="4">Avançar para confirmação seletiva (${selectedRows.length})</button>
            </div>
          </section>
        `;
      }
    } else if (state.importStep === 4) {
      const selectedNewRows = state.importMode === 'patrimonio' ? selectedPatrimony : selectedRows.filter((r) => getRowEffectKind(r) === 'new');
      const selectedLinkRows = state.importMode === 'patrimonio' ? [] : selectedRows.filter((r) => getRowEffectKind(r) === 'link');
      const countToImport = selectedNewRows.length + selectedLinkRows.length;
      const duplicatesBlocked = state.importMode === 'patrimonio' ? alreadyCommittedPatrimony.length : alreadyCommittedRows.length;
      const totalActive = state.importMode === 'patrimonio' ? activePatrimony.length : activeRows.length;
      const pendingCount = Math.max(0, totalActive - countToImport - duplicatesBlocked);
      const canConfirmImport = hasOrigin && countToImport > 0;

      stepHtml = `
        <section class="hm-panel">
          <h2 class="hm-section-title" tabindex="-1" data-step-heading style="margin-bottom:0.75rem">4. Confirmação seletiva antes de gravar</h2>
          <p class="hm-hint" style="margin-bottom:0.85rem">Origens incluídas neste lote: <strong>${escapeHtml(activeFiles.map((f) => f.name).join(', '))}</strong></p>

          ${
            !canConfirmImport
              ? `
            <div class="hm-callout hm-callout-attention" role="status" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">${duplicatesBlocked > 0 && countToImport === 0 ? 'Nenhuma nova linha pendente de efetivação (reimportação idempotente)' : 'Nenhuma linha elegível selecionada'}</div>
              <p>${
                duplicatesBlocked > 0 && countToImport === 0
                  ? `${duplicatesBlocked} linha(s) das origens selecionadas já foram efetivadas em lote anterior e permanecem bloqueadas contra duplicação (CA-27).`
                  : 'Volte à prévia e marque ao menos uma linha válida (ou resolva conflitos/pendências) antes de confirmar.'
              }</p>
            </div>
          `
              : ''
          }

          <div class="hm-kpi-grid" style="margin-bottom:1rem">
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">${state.importMode === 'estoque' ? 'Novas unidades de estoque' : state.importMode === 'patrimonio' ? 'Fotografias selecionadas' : 'Novas vendas históricas'}</p>
              <p class="hm-kpi-value hm-kpi-value-gain">${selectedNewRows.length}</p>
              <p class="hm-hint">Somente novos registros selecionados (nunca soma vínculos).</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Vínculos a existentes (sem nova venda)</p>
              <p class="hm-kpi-value">${selectedLinkRows.length}</p>
              <p class="hm-hint">Contagem separada de novas vendas/entradas (CA-27/28).</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Duplicadas bloqueadas / pendentes</p>
              <p class="hm-kpi-value">${duplicatesBlocked} / ${pendingCount}</p>
              <p class="hm-hint">Reenvio idempotente não gera cópias; pendentes seguem em revisão.</p>
            </div>
            <div class="hm-panel-subtle">
              <p class="hm-kpi-label">Impacto no Caixa / Corte (D-11)</p>
              <p class="hm-kpi-value hm-num">R$ 0,00</p>
              <p class="hm-hint">Corte ${escapeHtml(DATA.meta.dataCorteMigracao)} · Nunca cria caixa fictício (CA-29).</p>
            </div>
          </div>

          ${
            selectedLinkRows.length > 0
              ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:1rem">
              <div class="hm-callout-title">Vínculos selecionados (${selectedLinkRows.length}) — não criam nova venda</div>
              <ul style="margin:0.25rem 0 0 1.1rem;padding:0;font-size:0.85rem;color:var(--hm-text-secondary)">
                ${selectedLinkRows
                  .map((r) => `<li><strong translate="no">${escapeHtml(r.id)}</strong> (${escapeHtml(r.normalizedProduct)}) → <strong>${escapeHtml(r.linkedTargetLabel)}</strong></li>`)
                  .join('')}
              </ul>
            </div>
          `
              : ''
          }

          <div class="hm-actions-row" style="justify-content:space-between">
            <button type="button" class="hm-btn hm-btn-subtle" data-imp-step="3">Voltar à prévia</button>
            <div class="hm-actions-row">
              <button type="button" class="hm-btn hm-btn-ghost" data-imp-confirm-fail ${canConfirmImport ? '' : 'disabled'}>Simular falha parcial</button>
              <button type="button" class="hm-btn hm-btn-primary" data-imp-confirm ${canConfirmImport ? '' : 'disabled'}>Confirmar importação seletiva</button>
            </div>
          </div>
        </section>
      `;
    } else {
      const rep = state.importConfirmedReport;

      stepHtml = `
        <section class="hm-panel">
          <div class="hm-section-head">
            <h2 class="hm-section-title" tabindex="-1" data-step-heading>5. Resultado da importação e histórico de lotes</h2>
            ${
              rep
                ? badgeHtml(
                    rep.undone ? 'Revertido por compensação' : rep.failed > 0 ? 'Concluído com falha retentável' : 'Lote concluído',
                    rep.undone ? 'neutral' : rep.failed > 0 ? 'attention' : 'gain',
                    rep.failed > 0 ? '!' : '✓'
                  )
                : badgeHtml('Sem lote recém-confirmado', 'neutral', '○')
            }
          </div>

          ${
            !rep
              ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Nenhum lote efetivado nesta etapa ainda</div>
              <p>Selecione ao menos uma origem na Etapa 1, revise a prévia e confirme na Etapa 4 para gerar um novo lote auditável.</p>
            </div>
          `
              : rep.undone
                ? `
            <div class="hm-callout hm-callout-action" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Lote ${escapeHtml(rep.batchId)} revertido por evento compensatório</div>
              <p>Origem: ${escapeHtml(rep.filesLabel)} · Revertidos separadamente: ${rep.newImported} nova(s) entrada(s) e ${rep.linksApplied} vínculo(s) a existente(s), sem exclusão em cascata.</p>
            </div>
          `
                : rep.failed > 0
                  ? `
            <div class="hm-callout hm-callout-loss" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Falha parcial simulada no lote ${escapeHtml(rep.batchId)} — recuperação idempotente (CA-33)</div>
              <p>Origem: ${escapeHtml(rep.filesLabel)} · Efetivados até o momento: ${rep.newImported} nova(s) entrada(s) e ${rep.linksApplied} vínculo(s) a existente(s). Falharam: ${rep.failedNew} nova(s) e ${rep.failedLinks} vínculo(s). Repita o lote sem duplicar o que já foi confirmado.</p>
              <div class="hm-actions-row" style="margin-top:0.35rem">
                <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" data-imp-retry>Repetir somente pendentes (idempotente)</button>
              </div>
            </div>
          `
                  : `
            <div class="hm-callout hm-callout-gain" style="margin-bottom:0.9rem">
              <div class="hm-callout-title">Lote ${escapeHtml(rep.batchId)} registrado com proveniência completa</div>
              <p>Origem: ${escapeHtml(rep.filesLabel)} · ${rep.newImported} nova(s) entrada(s) efetivada(s) · ${rep.linksApplied} vínculo(s) a existente(s) (sem nova venda) · ${rep.duplicates} duplicata(s) bloqueada(s) · ${rep.pending} linha(s) mantida(s) fora · Caixa atual inalterado (R$ 0,00).</p>
            </div>
          `
          }

          ${
            rep && rep.linkedDetails && rep.linkedDetails.length > 0
              ? `
            <div class="hm-panel-subtle" style="margin-bottom:0.9rem">
              <strong class="hm-record-title">${rep.undone ? 'Vínculos revertidos neste lote' : 'Vínculos aplicados neste lote (sem nova venda)'}</strong>
              <ul style="margin:0.35rem 0 0 1.1rem;padding:0;font-size:0.85rem;color:var(--hm-text-secondary)">
                ${rep.linkedDetails
                  .map((ld) => `<li><strong translate="no">${escapeHtml(ld.rowId)}</strong> (${escapeHtml(ld.product)}) → <strong>${escapeHtml(ld.targetLabel)}</strong></li>`)
                  .join('')}
              </ul>
            </div>
          `
              : ''
          }

          <div class="hm-actions-row" style="margin-bottom:1rem">
            <button type="button" class="hm-btn hm-btn-subtle hm-btn-sm" data-nav="dashboard">Ver no Dashboard</button>
            ${
              rep
                ? `<button type="button" class="hm-btn hm-btn-danger hm-btn-sm" data-imp-undo ${rep.undone ? 'disabled' : ''}>Desfazer lote com segurança (compensação)</button>`
                : ''
            }
            <button type="button" class="hm-btn hm-btn-primary hm-btn-sm" data-imp-step="1">Nova importação (testar reenvio)</button>
          </div>

          <h3 class="hm-section-title" style="font-size:0.95rem;margin-bottom:0.5rem">Histórico de lotes importados</h3>
          <div class="hm-table-wrap">
            <table class="hm-table">
              <thead>
                <tr>
                  <th>Lote</th>
                  <th>Data</th>
                  <th>Arquivo(s)</th>
                  <th class="hm-num">Novas</th>
                  <th class="hm-num">Vínculos</th>
                  <th class="hm-num">Pendentes</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                ${state.importBatches
                  .map(
                    (b) => `
                  <tr>
                    <td><strong translate="no">${escapeHtml(b.id)}</strong></td>
                    <td class="hm-num">${escapeHtml(b.date)}</td>
                    <td>${escapeHtml(b.file)}</td>
                    <td class="hm-num">${b.imported}</td>
                    <td class="hm-num">${b.links || 0}</td>
                    <td class="hm-num">${b.pending}</td>
                    <td>${escapeHtml(b.status)}</td>
                  </tr>
                `
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </section>
      `;
    }

    return `
      <div class="hm-container">
        <div class="hm-page-head">
          <div>
            <h1 class="hm-page-title">Importação assistida XLSX / CSV</h1>
            <p class="hm-page-desc">Transferência seletiva de planilhas sem sobrescrever histórico nem criar caixa fictício (RF-10 · D-11 / D-18 / D-17).</p>
          </div>
        </div>

        <ol class="hm-stepper" aria-label="Etapas da importação">
          ${steps
            .map((s) => {
              const cls = s.n === state.importStep ? 'hm-step-active' : s.n < state.importStep ? 'hm-step-done' : '';
              const stepDisabled = !hasOrigin && s.n > 1 && s.n < 5;
              return `
                <li>
                  <button type="button" class="hm-step hm-step-btn ${cls}" data-imp-step="${s.n}" ${s.n === state.importStep ? 'aria-current="step"' : ''} ${stepDisabled ? 'disabled' : ''}>
                    <span class="hm-step-num">${s.n}</span>
                    <span>${escapeHtml(s.label)}</span>
                  </button>
                </li>
              `;
            })
            .join('')}
        </ol>

        ${stepHtml}
      </div>
    `;
  }

  // Modal de edição na prévia preservando identidade, decisão de conflito, divergência e vínculo (CA-26/28)
  function openEditImportRowModal(rowId) {
    const row = state.importRows.find((r) => r.id === rowId);
    if (!row) return;
    const linkTargets = getImportLinkTargetOptions();
    const showLinkSelector = row.isSimilarConflict || row.classification === 'Operação em andamento' || Boolean(row.suggestedTargetId);
    openModal({
      title: `Corrigir linha ${row.id}`,
      subtitle: `${row.sourceRef} · Identidade preservada (${row.id})`,
      bodyHtml: `
        <form id="imp-edit-form" data-imp-edit-id="${escapeHtml(row.id)}" class="hm-form-grid">
          <div class="hm-field" style="grid-column:1 / -1">
            <label class="hm-label" for="imp-edit-prod">Descrição normalizada (original preservado: “${escapeHtml(row.originalProduct)}”)</label>
            <input id="imp-edit-prod" name="product" type="text" class="hm-input" value="${escapeHtml(row.normalizedProduct)}">
          </div>
          <div class="hm-field">
            <label class="hm-label" for="imp-edit-cost">Custo unitário (vazio = ausente; 0,00 = zero explícito)</label>
            <input id="imp-edit-cost" name="cost" type="text" inputmode="decimal" class="hm-input hm-num" value="${row.unitCostCents === null ? '' : escapeHtml(centsToInput(row.unitCostCents))}" placeholder="Vazio = ausente…">
          </div>
          <div class="hm-field">
            <label class="hm-label" for="imp-edit-qty">Quantidade (deixe vazio se desconhecida)</label>
            <input id="imp-edit-qty" name="qty" type="number" min="1" step="1" class="hm-input hm-num" value="${row.quantity === null ? '' : row.quantity}" placeholder="Vazio = ausente…">
          </div>
          <div class="hm-field" style="grid-column:1 / -1">
            <label class="hm-label" for="imp-edit-class">Classificação da linha</label>
            <select id="imp-edit-class" name="classification" class="hm-select">
              ${['Venda histórica', 'Estoque inicial', 'Operação em andamento', 'Vínculo a registro existente', 'Pendência (confirmar custo R$ 0,00)', 'Conflito por similaridade', 'Ignorado']
                .map((opt) => `<option value="${opt}" ${row.classification === opt ? 'selected' : ''}>${opt}</option>`)
                .join('')}
            </select>
          </div>
          ${
            row.isSimilarConflict
              ? `
            <div class="hm-field" style="grid-column:1 / -1">
              <label class="hm-label" for="imp-edit-conflict">Decisão explícita de conflito por similaridade (obrigatória · CA-28)</label>
              <select id="imp-edit-conflict" name="conflictAction" class="hm-select">
                <option value="pendente" ${row.conflictAction === 'pendente' ? 'selected' : ''}>Pendente (permanece bloqueada até decisão)</option>
                <option value="vincular" ${row.conflictAction === 'vincular' ? 'selected' : ''}>Vincular ao registro existente (não cria nova venda)</option>
                <option value="distinta" ${row.conflictAction === 'distinta' ? 'selected' : ''}>Importar como ocorrência distinta</option>
                <option value="ignorar" ${row.conflictAction === 'ignorar' ? 'selected' : ''}>Ignorar linha</option>
              </select>
              <span class="hm-hint">Editar nome ou valores nunca remove automaticamente o estado de conflito.</span>
            </div>
          `
              : ''
          }
          ${
            showLinkSelector
              ? `
            <div class="hm-field" style="grid-column:1 / -1">
              <label class="hm-label" for="imp-edit-link">Vínculo explícito a aquisição aberta ou registro existente (opcional)</label>
              <select id="imp-edit-link" name="linkedTargetId" class="hm-select">
                <option value="">Sem vínculo (manter em revisão ou importar como nova)</option>
                ${linkTargets
                  .map((t) => `<option value="${escapeHtml(t.id)}" ${(row.linkedTargetId || '') === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`)
                  .join('')}
              </select>
              <span class="hm-hint">Vínculos são contados separadamente de novas vendas e não criam venda fechada duplicada.</span>
            </div>
          `
              : ''
          }
          ${
            row.issueType === 'divergence' || row.divergenceResolved !== undefined
              ? `
            <label class="hm-check-label" style="grid-column:1 / -1">
              <input type="checkbox" name="resolveDivergence" ${row.divergenceResolved ? 'checked' : ''}>
              <span>Confirmo a conferência dos valores e resolvo a divergência de total da planilha (CA-26)</span>
            </label>
          `
              : ''
          }
          <label class="hm-check-label" style="grid-column:1 / -1">
            <input type="checkbox" name="confirmZeroCost" ${row.zeroCostConfirmed ? 'checked' : ''}>
            <span>Confirmo explicitamente custo R$ 0,00 quando aplicável (ex.: peça oriunda de lote anterior · D-18)</span>
          </label>
        </form>
      `,
      footerHtml: `
        <button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Cancelar</button>
        <button type="submit" form="imp-edit-form" class="hm-btn hm-btn-primary">Salvar correção na prévia</button>
      `,
    });
  }

  function openCancelReservationModal(resId) {
    const res = state.reservations.find((r) => r.id === resId);
    if (!res) return;
    openModal({
      title: `Tratar cancelamento da reserva ${res.id}`,
      subtitle: `${res.itemTitle} · Sinal recebido: ${formatBRL(res.depositCents)}`,
      bodyHtml: `
        <div class="hm-callout hm-callout-attention">
          <div class="hm-callout-title">Tratamento obrigatório do sinal (RF-04 / D-06)</div>
          <p>O sistema não presume retenção automática nem devolução silenciosa. Escolha o destino explícito do sinal antes de liberar o item ao estoque disponível.</p>
        </div>
        <form id="cancel-res-form" data-cancel-res-id="${escapeHtml(res.id)}">
          <fieldset class="hm-fieldset">
            <legend>Destino do sinal de ${formatBRL(res.depositCents)}</legend>
            <label class="hm-check-label" style="display:flex">
              <input type="radio" name="depositAction" value="devolver" checked>
              <span>Devolver integralmente ao comprador (registra saída de caixa de ${formatBRL(res.depositCents)} · CA-07)</span>
            </label>
            <label class="hm-check-label" style="display:flex">
              <input type="radio" name="depositAction" value="reter">
              <span>Registrar retenção fundamentada (exige motivo e confirmação expressa)</span>
            </label>
          </fieldset>
          <div class="hm-field" style="margin-top:0.75rem">
            <label class="hm-label" for="cancel-res-reason">Motivo / fundamento do cancelamento</label>
            <input id="cancel-res-reason" name="reason" type="text" class="hm-input" value="Desistência do comprador dentro do combinado" required>
          </div>
        </form>
      `,
      footerHtml: `
        <button type="button" class="hm-btn hm-btn-subtle" data-close-modal>Voltar</button>
        <button type="submit" form="cancel-res-form" class="hm-btn hm-btn-danger">Confirmar cancelamento e liberar item</button>
      `,
    });
  }

  // Atualizações in-place (sem destruir inputs ou botões durante edição · P1-4)
  function refreshLiveFormOutputs() {
    if (state.route === 'aquisicao-nova' && state.acqWizard.step === 2) {
      const { distributableCents, computedAlloc, allocatedSum, allocDiff } = computeAcqAllocationState();
      const distEl = document.querySelector('[data-live="acq-distributable"]');
      if (distEl) distEl.textContent = formatBRL(distributableCents);
      computedAlloc.forEach((v, idx) => {
        const el = document.querySelector(`[data-live="comp-alloc-${idx}"]`);
        if (el) el.textContent = formatBRL(v);
      });
      const callout = document.querySelector('[data-live="acq-alloc-callout"]');
      const titleEl = document.querySelector('[data-live="acq-alloc-title"]');
      const descEl = document.querySelector('[data-live="acq-alloc-desc"]');
      if (callout) {
        callout.classList.toggle('hm-callout-gain', allocDiff === 0);
        callout.classList.toggle('hm-callout-loss', allocDiff !== 0);
      }
      if (titleEl) titleEl.textContent = `Conferência de soma exata: ${formatBRL(allocatedSum)} de ${formatBRL(distributableCents)}`;
      if (descEl) {
        descEl.textContent =
          allocDiff === 0
            ? 'A soma das parcelas bate exatamente com o custo distribuível (centavos exatos).'
            : `Diferença de ${formatBRL(Math.abs(allocDiff))}. Ajuste os valores manuais ou use alocação proporcional antes de confirmar.`;
      }
    }

    if (state.route === 'venda-nova' && state.saleWizard.step === 2) {
      const { receivableOrBalanceCents } = computeSaleWizardTotals();
      const recEl = document.querySelector('[data-live="sale-receivable"]');
      if (recEl) recEl.textContent = formatBRL(receivableOrBalanceCents);
    }

    if (state.route === 'troca-nova' && state.tradeWizard.step === 2) {
      const errEl = document.querySelector('[data-live="trade-boot-date-error"]');
      if (errEl) errEl.hidden = !isTradeBootDateMissing(state.tradeWizard);
    }
  }

  function renderApp() {
    renderNavigation();
    const main = document.getElementById('conteudo-principal');
    let html = '';
    switch (state.route) {
      case 'dashboard':
        html = renderDashboard();
        break;
      case 'aquisicoes':
        html = renderAcquisitionsList();
        break;
      case 'aquisicao-nova':
        html = renderAcquisitionWizard();
        break;
      case 'aquisicao-detalhe':
        html = renderAcquisitionDetail();
        break;
      case 'estoque':
        html = renderInventory();
        break;
      case 'item-detalhe':
        html = renderItemDetail();
        break;
      case 'vendas':
        html = renderSalesAndReservations();
        break;
      case 'venda-nova':
        html = renderSaleWizard();
        break;
      case 'trocas':
        html = renderTrades();
        break;
      case 'troca-nova':
        html = renderTradeWizard();
        break;
      case 'importar':
        html = renderImportWizard();
        break;
      default:
        html = renderDashboard();
    }
    main.innerHTML = html;
  }

  // =========================================================================
  // DELEGAÇÃO DE EVENTOS
  // =========================================================================
  document.addEventListener('click', (event) => {
    const target = event.target.closest('button, a');
    if (!target) {
      if (event.target.id === 'modal-backdrop') closeModal(true);
      return;
    }

    if (target.id === 'modal-close-btn' || target.hasAttribute('data-close-modal')) {
      closeModal(true);
      return;
    }

    if (target.hasAttribute('data-open-new-op')) {
      openNewOperationModal();
      return;
    }

    if (target.hasAttribute('data-open-more') || target.hasAttribute('data-open-prefs')) {
      openMobileMoreModal();
      return;
    }

    if (target.hasAttribute('data-open-decisions')) {
      openDecisionsModal();
      return;
    }

    if (target.hasAttribute('data-open-decisions-from-modal')) {
      openDecisionsModal();
      return;
    }

    if (target.hasAttribute('data-future-feature')) {
      openFutureStageNotice(
        target.getAttribute('data-future-feature'),
        target.getAttribute('data-future-stage'),
        target.getAttribute('data-future-desc')
      );
      return;
    }

    if (target.hasAttribute('data-reset-ui-state')) {
      state.uiState = 'normal';
      renderApp();
      showToast('Exibição restaurada para o estado normal com exemplos.');
      return;
    }

    if (target.hasAttribute('data-retry-recovery')) {
      state.uiState = 'normal';
      renderApp();
      showToast('Conexão restabelecida e tela carregada sem perda de dados.');
      return;
    }

    if (target.hasAttribute('data-nav-recover')) {
      state.uiState = 'normal';
      navigate(target.getAttribute('data-nav-recover'));
      return;
    }

    if (target.hasAttribute('data-clear-drilldown')) {
      state.drilldownScope = null;
      if (state.route === 'estoque') state.invCategory = 'Todas';
      renderApp();
      showToast('Recorte limpo.');
      return;
    }

    if (target.hasAttribute('data-nav')) {
      const dest = target.getAttribute('data-nav');
      if (dest !== 'estoque' && dest !== 'vendas') {
        state.drilldownScope = null;
      }
      navigate(dest);
      return;
    }

    if (target.hasAttribute('data-nav-close')) {
      closeModal(false);
      state.drilldownScope = null;
      navigate(target.getAttribute('data-nav-close'));
      return;
    }

    if (target.hasAttribute('data-nav-sale-mode')) {
      closeModal(false);
      state.saleWizard.mode = target.getAttribute('data-nav-sale-mode');
      state.saleWizard.fromReservationId = null;
      state.saleWizard.reusedDepositCents = 0;
      state.saleWizard.step = 1;
      navigate('venda-nova');
      return;
    }

    // Dashboard
    if (target.hasAttribute('data-dash-tab') || target.hasAttribute('data-dash-tab-jump')) {
      state.dashTab = target.getAttribute('data-dash-tab') || target.getAttribute('data-dash-tab-jump');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-dash-drill')) {
      const dest = target.getAttribute('data-dash-drill');
      const pInfo = PERIOD_META[state.dashPeriod] || PERIOD_META['dez-2026'];
      state.drilldownScope = {
        period: state.dashPeriod,
        periodLabel: pInfo.label,
        source: state.dashSource,
        sourceLabel: SOURCE_LABELS[state.dashSource],
        category: state.dashCategory,
      };
      if (dest === 'estoque') {
        state.invCategory = state.dashCategory;
        state.invStatus = 'Todos';
        state.invSearch = '';
      } else if (dest === 'vendas') {
        state.salesTab = 'vendas';
      }
      navigate(dest);
      return;
    }

    if (target.hasAttribute('data-filter-inventory-cat')) {
      const cat = target.getAttribute('data-filter-inventory-cat');
      const pInfo = PERIOD_META[state.dashPeriod] || PERIOD_META['dez-2026'];
      state.drilldownScope = {
        period: state.dashPeriod,
        periodLabel: pInfo.label,
        source: state.dashSource,
        sourceLabel: SOURCE_LABELS[state.dashSource],
        category: cat,
      };
      state.invCategory = cat;
      state.invStatus = 'Todos';
      state.invSearch = '';
      navigate('estoque');
      showToast(`Estoque filtrado pela categoria ${cat} (recorte preservado).`);
      return;
    }

    if (target.hasAttribute('data-open-import-patrimonio')) {
      state.importMode = 'patrimonio';
      if (!state.importSelectedFiles.includes('f3')) state.importSelectedFiles.push('f3');
      state.importStep = 3;
      navigate('importar');
      return;
    }

    // Aquisições
    if (target.hasAttribute('data-acq-filter')) {
      state.acqFilterCost = target.getAttribute('data-acq-filter');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-open-acq')) {
      navigate('aquisicao-detalhe', target.getAttribute('data-open-acq'));
      return;
    }

    if (target.hasAttribute('data-acq-step')) {
      state.acqWizard.step = Number(target.getAttribute('data-acq-step'));
      renderApp();
      focusStepHeading();
      return;
    }

    if (target.hasAttribute('data-acq-alloc-mode')) {
      const mode = target.getAttribute('data-acq-alloc-mode');
      state.acqWizard.allocationMode = mode;
      if (mode === 'pendente') state.acqWizard.costMode = 'pendente';
      else if (state.acqWizard.costMode === 'pendente') state.acqWizard.costMode = 'conhecido';
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-demo-100')) {
      state.acqWizard.costMode = 'conhecido';
      state.acqWizard.contractedReais = '1,00';
      state.acqWizard.entryExpenseReais = '0,00';
      state.acqWizard.allocationMode = 'proporcional';
      state.acqWizard.components = [
        { name: 'Cabo DisplayPort (Peça 1)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 34, defect: '' },
        { name: 'Cabo HDMI (Peça 2)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 33, defect: '' },
        { name: 'Adaptador PCIe (Peça 3)', category: 'SSD / RAM', condition: 'Usado', status: 'Disponível', weight: 1, manualCents: 33, defect: '' },
      ];
      renderApp();
      showToast('Exemplo CA-02 aplicado: 100 centavos divididos em 34 / 33 / 33 centavos.');
      return;
    }

    if (target.hasAttribute('data-acq-add-comp')) {
      state.acqWizard.components.push({
        name: `Componente exemplo ${state.acqWizard.components.length + 1}`,
        category: 'SSD / RAM',
        condition: 'Usado',
        status: 'Disponível',
        weight: 300,
        manualCents: 0,
        defect: '',
      });
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-remove-comp')) {
      state.acqWizard.components.splice(Number(target.getAttribute('data-acq-remove-comp')), 1);
      renderApp();
      return;
    }

    if (target.hasAttribute('data-acq-confirm')) {
      const w = state.acqWizard;
      const newId = `AQ-2026-0${state.acquisitions.length + 1}`;
      const unknown = w.costMode === 'desconhecido';
      const pending = w.costMode === 'pendente' || w.allocationMode === 'pendente';
      const { contractedCents, expenseCents, distributableCents, paidCents, computedAlloc } = computeAcqAllocationState();

      state.acquisitions.unshift({
        id: newId,
        title: w.title || `Nova aquisição ${newId}`,
        type: w.type,
        date: w.date,
        dateBr: formatDateBr(w.date),
        seller: w.seller || 'Não informado',
        costStatus: unknown ? 'desconhecido' : pending ? 'pendente_alocacao' : 'alocado',
        contractedCostCents: contractedCents,
        entryExpenseCents: expenseCents,
        paidCents,
        paymentStatus: w.paymentMode === 'vista' ? 'Pago à vista' : w.paymentMode === 'prazo' ? 'A prazo' : 'Pagamento parcial',
        allocationMode: unknown ? 'Custo desconhecido' : pending ? 'Alocação pendente' : w.allocationMode,
        status: unknown ? 'Custo desconhecido · Aberto' : pending ? 'Alocação pendente · Aberto' : 'Aberto · Alocado',
        statusTone: unknown || pending ? 'attention' : 'action',
        ageDays: 0,
        recoveredCashCents: 0,
        realizedProfitCents: null,
        receivablesCents: 0,
        remainingStockCostCents: unknown || pending ? null : distributableCents,
        projectedExtraCents: 0,
        recoveryDays: null,
        closingDays: null,
        notes: 'Registrado localmente na sessão de demonstração de UX-01.',
        timeline: [{ date: formatDateBr(w.date), kind: 'Aquisição', text: `Entrada simulada com ${w.components.length} unidade(s).` }],
      });

      w.components.forEach((c, idx) => {
        const itId = `IT-0${state.inventory.length + 10}`;
        state.inventory.unshift({
          id: itId,
          sku: `HM-EX-${String(state.inventory.length + 30).padStart(4, '0')}`,
          title: c.name,
          category: c.category,
          brand: 'Exemplo',
          model: c.name,
          condition: c.condition,
          status: c.status,
          statusTone: c.status === 'Disponível' ? 'gain' : 'attention',
          ageDays: 0,
          ageTier: 'Saudável (0–15 d)',
          acquisitionId: newId,
          originSummary: `${newId} (Cadastro simulado)`,
          costCents: unknown || pending ? null : computedAlloc[idx],
          costNote: unknown ? 'Custo desconhecido' : pending ? 'Alocação pendente no lote' : 'Alocado na entrada',
          announcedPriceCents: null,
          minPriceCents: null,
          estimatedLiquidationCents: null,
          soldPriceCents: null,
          physicalInStock: true,
          availableForSale: c.status === 'Disponível',
          openedPhysically: 'Ainda não avaliado',
          maintenanceCostCents: 0,
          defects: c.defect || 'Nenhuma avaria informada.',
          priceHistory: [],
          movements: [{ date: formatDateBr(w.date), type: 'Entrada', detail: `Aquisição simulada ${newId}.` }],
        });
      });

      state.acqWizard.step = 1;
      navigate('aquisicao-detalhe', newId);
      showToast(`Aquisição ${newId} simulada com sucesso nesta sessão.`);
      return;
    }

    // Estoque
    if (target.hasAttribute('data-open-item')) {
      navigate('item-detalhe', target.getAttribute('data-open-item'));
      return;
    }

    if (target.hasAttribute('data-inv-clear')) {
      state.invSearch = '';
      state.invStatus = 'Todos';
      state.invCondition = 'Todas';
      state.invAge = 'Todas';
      state.invOrigin = 'Todas';
      state.invCategory = 'Todas';
      state.drilldownScope = null;
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sell-item')) {
      const it = state.inventory.find((i) => i.id === target.getAttribute('data-sell-item'));
      state.saleWizard.mode = 'venda';
      state.saleWizard.itemId = it.id;
      state.saleWizard.grossReais = centsToInput(it.announcedPriceCents || 50000);
      state.saleWizard.fromReservationId = null;
      state.saleWizard.reusedDepositCents = 0;
      state.saleWizard.step = 1;
      navigate('venda-nova');
      return;
    }

    // Vendas & Reservas
    if (target.hasAttribute('data-sales-tab')) {
      state.salesTab = target.getAttribute('data-sales-tab');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sale-mode')) {
      state.saleWizard.mode = target.getAttribute('data-sale-mode');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-sale-step')) {
      state.saleWizard.step = Number(target.getAttribute('data-sale-step'));
      renderApp();
      focusStepHeading();
      return;
    }

    if (target.hasAttribute('data-convert-res')) {
      const res = state.reservations.find((r) => r.id === target.getAttribute('data-convert-res'));
      if (res) {
        state.saleWizard.mode = 'venda';
        state.saleWizard.fromReservationId = res.id;
        state.saleWizard.itemId = res.itemId;
        state.saleWizard.customer = res.customer;
        state.saleWizard.grossReais = centsToInput(res.agreedTotalCents);
        state.saleWizard.discountReais = '0,00';
        state.saleWizard.feesReais = '0,00';
        state.saleWizard.reusedDepositCents = res.depositCents;
        state.saleWizard.paidNowReais = centsToInput(res.balanceCents);
        state.saleWizard.step = 2;
        navigate('venda-nova');
        showToast(`Reserva ${res.id} carregada com sinal reaproveitado (${formatBRL(res.depositCents)}).`);
      }
      return;
    }

    if (target.hasAttribute('data-cancel-res')) {
      openCancelReservationModal(target.getAttribute('data-cancel-res'));
      return;
    }

    if (target.hasAttribute('data-sale-confirm')) {
      const w = state.saleWizard;
      const item = state.inventory.find((i) => i.id === w.itemId);
      const { grossCents, discountCents, feesCents, netRevenueCents, paidNowCents, reusedCents, receivableOrBalanceCents } = computeSaleWizardTotals();

      if (w.mode === 'reserva') {
        const resId = `RES-0${state.reservations.length + 15}`;
        state.reservations.unshift({
          id: resId,
          itemId: item.id,
          itemTitle: `${item.model} (${item.sku})`,
          category: item.category,
          customer: w.customer || 'Comprador não informado',
          createdDate: formatDateBr(w.cashDate),
          expiresDate: formatDateBr(w.expiresDate),
          agreedTotalCents: grossCents,
          depositCents: paidNowCents,
          depositDate: formatDateBr(w.cashDate),
          balanceCents: Math.max(0, grossCents - paidNowCents),
          paymentMethod: w.paymentMethod,
          status: 'Ativa com sinal',
          statusTone: 'action',
          notes: 'Reserva simulada na sessão UX-01. Sinal registrado no caixa sem reconhecer receita.',
        });
        if (item) {
          item.status = 'Reservado';
          item.statusTone = 'action';
          item.availableForSale = false;
        }
        state.salesTab = 'reservas';
        state.saleWizard.step = 1;
        navigate('vendas');
        showToast(`Reserva ${resId} criada. Item bloqueado e sinal registrado no caixa.`);
      } else {
        const saleId = `VN-2026-${state.sales.length + 12}`;
        state.sales.unshift({
          id: saleId,
          title: `Venda ${item ? item.model : 'Item'} (${saleId})`,
          items: [item ? item.title : 'Item'],
          category: item ? item.category : 'GPU',
          origin: 'app',
          month: w.competenceDate.slice(0, 7),
          customer: w.customer || 'Comprador não informado',
          channel: w.channel,
          competenceDate: formatDateBr(w.competenceDate),
          grossCents,
          discountCents,
          feesCents,
          netRevenueCents,
          paidNowCents,
          paidDate: formatDateBr(w.cashDate),
          reusedDepositCents: reusedCents,
          receivableCents: receivableOrBalanceCents,
          receivableDue: receivableOrBalanceCents > 0 ? formatDateBr(w.receivableDue) : 'Quitada',
          costCents: item ? item.costCents : null,
          profitCents: item && item.costCents !== null ? netRevenueCents - item.costCents : null,
          status: receivableOrBalanceCents > 0 ? 'Concluída · Com recebível' : 'Concluída e quitada',
          statusTone: receivableOrBalanceCents > 0 ? 'action' : 'gain',
          note: 'Venda simulada na sessão UX-01 (competência e caixa separados).',
        });
        if (item) {
          item.status = 'Vendido';
          item.statusTone = 'gain';
          item.physicalInStock = false;
          item.availableForSale = false;
          item.soldPriceCents = grossCents;
        }
        if (w.fromReservationId) {
          state.reservations = state.reservations.filter((r) => r.id !== w.fromReservationId);
        }
        state.salesTab = 'vendas';
        state.saleWizard.step = 1;
        state.saleWizard.fromReservationId = null;
        state.saleWizard.reusedDepositCents = 0;
        navigate('vendas');
        showToast(`Venda ${saleId} simulada com competência, caixa e recebível separados.`);
      }
      return;
    }

    // Trocas
    if (target.hasAttribute('data-select-trade')) {
      state.selectedTradeId = target.getAttribute('data-select-trade');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-step')) {
      state.tradeWizard.step = Number(target.getAttribute('data-trade-step'));
      renderApp();
      focusStepHeading();
      return;
    }

    if (target.hasAttribute('data-trade-preset')) {
      const p = target.getAttribute('data-trade-preset');
      if (p === '1:1') {
        state.tradeWizard.preset = '1:1';
        state.tradeWizard.delivered = [{ sku: 'HM-GPU-0009', name: 'GPU RTX 3060 12GB', origin: 'AQ-2026-04', costCents: 100000 }];
        state.tradeWizard.received = [{ name: 'GPU RX 6700 XT 12GB', condition: 'Seminovo', agreedReais: '1000,00' }];
        state.tradeWizard.bootDirection = 'recebida';
        state.tradeWizard.bootReais = '300,00';
        state.tradeWizard.bootStatus = 'liquidada';
      } else {
        state.tradeWizard.preset = 'multipla';
        state.tradeWizard.delivered = [
          { sku: 'HM-GPU-0006', name: 'GPU RTX 3070 8GB (GPU A)', origin: 'AQ-2026-04', costCents: 130000 },
          { sku: 'HM-PSU-0007', name: 'Fonte 750W Gold (Fonte A)', origin: 'AQ-2026-04', costCents: 20000 },
        ];
        state.tradeWizard.received = [
          { name: 'GPU RTX 4060 Ti 8GB (GPU B)', condition: 'Seminovo', agreedReais: '1600,00' },
          { name: 'Fonte 650W 80+ Bronze (Fonte B)', condition: 'Usado', agreedReais: '200,00' },
        ];
        state.tradeWizard.bootDirection = 'recebida';
        state.tradeWizard.bootReais = '550,00';
        state.tradeWizard.bootStatus = 'liquidada';
      }
      renderApp();
      showToast(`Cenário de troca ${p === '1:1' ? '1:1' : 'GPU + fonte por GPU + fonte + R$ 550'} carregado.`);
      return;
    }

    if (target.hasAttribute('data-trade-add-recv')) {
      state.tradeWizard.received.push({
        name: `Peça recebida ${state.tradeWizard.received.length + 1}`,
        condition: 'Usado',
        agreedReais: '250,00',
      });
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-remove-recv')) {
      state.tradeWizard.received.splice(Number(target.getAttribute('data-trade-remove-recv')), 1);
      renderApp();
      return;
    }

    if (target.hasAttribute('data-trade-set-pending')) {
      state.tradeWizard.bootStatus = 'pendente';
      renderApp();
      showToast('Volta alterada para Pendente (sem lançamento efetivo no caixa).');
      return;
    }

    if (target.hasAttribute('data-trade-confirm')) {
      const w = state.tradeWizard;
      if (isTradeBootDateMissing(w)) {
        showToast('Informe a data efetiva do caixa ou altere a volta para Pendente antes de confirmar (D-22).');
        return;
      }
      const isMulti = w.received.length > 1;
      const bootCents = w.bootDirection === 'nenhuma' ? 0 : parseReaisToCents(w.bootReais) || 0;
      const effBootStatus = w.bootDirection === 'nenhuma' || bootCents === 0 ? 'nenhuma' : w.bootStatus;
      const newId = `TR-2026-0${state.trades.length + 1}`;
      const createdTrade = {
        id: newId,
        kind: isMulti ? 'multipla' : '1:1',
        title: `${isMulti ? 'Troca múltipla' : 'Troca 1:1'} simulada (${newId})`,
        date: formatDateBr(w.date),
        counterparty: w.counterparty || 'Não informado',
        originBatchId: w.delivered[0]?.origin || 'AQ-2026-04',
        status: isMulti
          ? effBootStatus === 'pendente'
            ? 'Concluída · Volta pendente e D-07 pendente'
            : 'Concluída · Rateio/lucro pendente (D-07)'
          : effBootStatus === 'pendente'
            ? 'Concluída · Volta pendente'
            : 'Concluída · Aguardando revenda',
        statusTone: isMulti || effBootStatus === 'pendente' ? 'attention' : 'gain',
        ruleStatus: isMulti ? 'Decisão D-07 pendente' : 'Regra 1:1 confirmada',
        delivered: JSON.parse(JSON.stringify(w.delivered)),
        received: w.received.map((r, i) => ({
          sku: `HM-TR-${state.trades.length + 10 + i}`,
          name: r.name,
          condition: r.condition,
          agreedValueCents: parseReaisToCents(r.agreedReais) || 0,
          currentStatus: 'Disponível em estoque (simulado)',
        })),
        bootDirection: w.bootDirection,
        bootStatus: effBootStatus,
        bootCents,
        bootCashDate: effBootStatus === 'liquidada' ? formatDateBr(w.bootDate) : null,
        bootDueDate: effBootStatus === 'pendente' && isValidDateString(w.bootDueDate) ? formatDateBr(w.bootDueDate) : null,
        expensesCents: parseReaisToCents(w.expensesReais) || 0,
        profitRuleText: isMulti
          ? 'Pendente de decisão D-07: o protótipo não calcula nem assume rateio ou lucro intermediário.'
          : 'Lucro final entra no mês da revenda da peça recebida, contando a volta efetiva uma única vez.',
        resaleTrace: [],
      };
      const bootDesc = describeTradeBoot(createdTrade);
      createdTrade.resaleTrace = [
        { step: '1. Origem', label: `Lote ${createdTrade.originBatchId}`, detail: 'Vínculo de origem preservado na troca.' },
        { step: '2. Troca', label: `${newId} (${createdTrade.date})`, detail: `${w.delivered.length} entregue(s) → ${w.received.length} recebida(s). ${bootDesc.summaryLine}` },
      ];
      state.trades.unshift(createdTrade);
      state.selectedTradeId = newId;
      state.tradeWizard.step = 1;
      navigate('trocas');
      showToast(`Troca ${newId} simulada (${bootDesc.cashLabel} no caixa).`);
      return;
    }

    // Importação
    if (target.hasAttribute('data-imp-step')) {
      const nextStep = Number(target.getAttribute('data-imp-step'));
      if (getActiveImportFiles().length === 0 && nextStep > 1 && nextStep < 5) {
        showToast('Selecione ao menos um arquivo de origem antes de avançar.');
        return;
      }
      state.importStep = nextStep;
      renderApp();
      focusStepHeading();
      return;
    }

    if (target.hasAttribute('data-imp-filter')) {
      state.importFilter = target.getAttribute('data-imp-filter');
      renderApp();
      return;
    }

    if (target.hasAttribute('data-imp-edit-row')) {
      openEditImportRowModal(target.getAttribute('data-imp-edit-row'));
      return;
    }

    if (target.hasAttribute('data-imp-link-open')) {
      const rowId = target.getAttribute('data-imp-link-open');
      const row = state.importRows.find((r) => r.id === rowId);
      if (row && row.suggestedTargetId) {
        row.linkedTargetId = row.suggestedTargetId;
        row.linkedTargetLabel = row.suggestedTargetLabel;
        row.classification = 'Vínculo a aquisição aberta';
        row.issueType = 'ok';
        row.issueLabel = `Vínculo à aquisição ${row.suggestedTargetId}`;
        row.selected = true;
        renderApp();
        showToast(`${rowId} vinculado à aquisição aberta ${row.suggestedTargetId} (não cria venda fechada).`);
      }
      return;
    }

    if (target.hasAttribute('data-imp-conflict')) {
      const rowId = target.getAttribute('data-imp-conflict');
      const choice = target.getAttribute('data-conflict-choice');
      const row = state.importRows.find((r) => r.id === rowId);
      if (row) {
        row.conflictAction = choice;
        if (choice === 'distinta') {
          row.linkedTargetId = null;
          row.linkedTargetLabel = null;
          row.issueType = 'ok';
          row.issueLabel = 'Conflito resolvido · Ocorrência distinta';
          row.classification = 'Venda histórica (ocorrência distinta)';
          row.selected = true;
          showToast(`Conflito ${rowId} marcado para importar como ocorrência distinta.`);
        } else if (choice === 'vincular') {
          row.linkedTargetId = row.suggestedTargetId || 'VN-2026-10';
          row.linkedTargetLabel = row.suggestedTargetLabel || 'VN-2026-10 · Venda avulsa SSD + Gabinete (Lote AQ-2026-01)';
          row.issueType = 'ok';
          row.issueLabel = `Vínculo → ${row.linkedTargetId}`;
          row.classification = 'Vínculo a registro existente';
          row.selected = true;
          showToast(`Conflito ${rowId} vinculado ao registro ${row.linkedTargetId} (sem criar nova venda).`);
        } else {
          row.linkedTargetId = null;
          row.linkedTargetLabel = null;
          row.classification = 'Ignorado (conflito)';
          row.issueLabel = 'Conflito ignorado';
          row.selected = false;
          showToast(`Conflito ${rowId} ignorado.`);
        }
        renderApp();
      }
      return;
    }

    if (target.hasAttribute('data-imp-confirm') || target.hasAttribute('data-imp-confirm-fail')) {
      const activeFiles = getActiveImportFiles();
      if (activeFiles.length === 0) {
        showToast('Selecione ao menos uma origem antes de confirmar.');
        return;
      }
      const isFail = target.hasAttribute('data-imp-confirm-fail');
      const filesLabel = activeFiles.map((f) => f.name).join(', ');
      const batchId = `LOTE-IMP-00${state.importBatches.length + 5}`;

      if (state.importMode === 'patrimonio') {
        const activePat = getActivePatrimonySnapshots();
        const eligible = activePat.filter((p) => p.include && !p.committedBatchId);
        if (eligible.length === 0) {
          showToast('Nenhuma fotografia patrimonial nova selecionada.');
          return;
        }
        const toCommit = isFail ? eligible.slice(0, eligible.length - 1) : eligible;
        const failedItems = isFail ? eligible.slice(eligible.length - 1) : [];
        toCommit.forEach((p) => {
          p.committedBatchId = batchId;
          p.include = false;
        });
        state.importPendingRetryIds = failedItems.map((p) => p.id);
        const dupCount = activePat.filter((p) => p.committedBatchId && p.committedBatchId !== batchId).length;
        state.importConfirmedReport = {
          batchId,
          mode: 'patrimonio',
          filesLabel,
          newImported: toCommit.length,
          linksApplied: 0,
          linkedDetails: [],
          duplicates: dupCount,
          pending: Math.max(0, activePat.length - toCommit.length - dupCount),
          failed: failedItems.length,
          failedNew: failedItems.length,
          failedLinks: 0,
          committedIds: toCommit.map((p) => p.id),
          undone: false,
        };
      } else {
        const activeRows = getActiveImportRows();
        const eligible = activeRows.filter((r) => r.selected && isRowSelectableForImport(r));
        if (eligible.length === 0) {
          showToast('Nenhuma linha elegível selecionada para efetivar.');
          return;
        }
        const toCommit = isFail ? eligible.slice(0, eligible.length - 1) : eligible;
        const failedItems = isFail ? eligible.slice(eligible.length - 1) : [];
        toCommit.forEach((r) => {
          r.committedBatchId = batchId;
          r.selected = false;
        });
        state.importPendingRetryIds = failedItems.map((r) => r.id);
        const dupCount = activeRows.filter((r) => (r.committedBatchId && r.committedBatchId !== batchId) || r.issueType === 'duplicate_exact').length;
        const committedNew = toCommit.filter((r) => getRowEffectKind(r) === 'new');
        const committedLinks = toCommit.filter((r) => getRowEffectKind(r) === 'link');
        const failedNew = failedItems.filter((r) => getRowEffectKind(r) === 'new').length;
        const failedLinks = failedItems.filter((r) => getRowEffectKind(r) === 'link').length;

        state.importConfirmedReport = {
          batchId,
          mode: state.importMode,
          filesLabel,
          newImported: committedNew.length,
          linksApplied: committedLinks.length,
          linkedDetails: committedLinks.map((r) => ({
            rowId: r.id,
            product: r.normalizedProduct,
            targetId: r.linkedTargetId,
            targetLabel: r.linkedTargetLabel,
          })),
          duplicates: dupCount,
          pending: Math.max(0, activeRows.length - toCommit.length - dupCount),
          failed: failedItems.length,
          failedNew,
          failedLinks,
          committedIds: toCommit.map((r) => r.id),
          undone: false,
        };
      }

      state.importBatches.unshift({
        id: batchId,
        date: DATA.meta.dataReferencia,
        file: filesLabel,
        imported: state.importConfirmedReport.newImported,
        links: state.importConfirmedReport.linksApplied,
        pending: state.importConfirmedReport.pending,
        status: isFail ? 'Falha parcial (retentável)' : 'Efetivado seletivamente',
      });
      state.importStep = 5;
      renderApp();
      focusStepHeading();
      showToast(isFail ? 'Falha parcial simulada. Retentativa segura disponível.' : `Lote ${batchId} efetivado na simulação.`);
      return;
    }

    if (target.hasAttribute('data-imp-retry')) {
      const rep = state.importConfirmedReport;
      if (rep && state.importPendingRetryIds.length > 0) {
        if (rep.mode === 'patrimonio') {
          state.patrimonySnapshots.forEach((p) => {
            if (state.importPendingRetryIds.includes(p.id) && !p.committedBatchId) {
              p.committedBatchId = rep.batchId;
              p.include = false;
              rep.committedIds.push(p.id);
              rep.newImported += 1;
              rep.pending = Math.max(0, rep.pending - 1);
            }
          });
        } else {
          state.importRows.forEach((r) => {
            if (state.importPendingRetryIds.includes(r.id) && !r.committedBatchId) {
              r.committedBatchId = rep.batchId;
              r.selected = false;
              rep.committedIds.push(r.id);
              if (getRowEffectKind(r) === 'link') {
                rep.linksApplied += 1;
                rep.linkedDetails.push({
                  rowId: r.id,
                  product: r.normalizedProduct,
                  targetId: r.linkedTargetId,
                  targetLabel: r.linkedTargetLabel,
                });
              } else {
                rep.newImported += 1;
              }
              rep.pending = Math.max(0, rep.pending - 1);
            }
          });
        }
        rep.failed = 0;
        rep.failedNew = 0;
        rep.failedLinks = 0;
        state.importPendingRetryIds = [];
        const batchEntry = state.importBatches.find((b) => b.id === rep.batchId);
        if (batchEntry) {
          batchEntry.imported = rep.newImported;
          batchEntry.links = rep.linksApplied;
          batchEntry.pending = rep.pending;
          batchEntry.status = 'Concluído após retentativa idempotente';
        }
      }
      renderApp();
      showToast('Retentativa concluída preservando a separação entre novas entradas e vínculos.');
      return;
    }

    if (target.hasAttribute('data-imp-undo')) {
      const rep = state.importConfirmedReport;
      if (rep && !rep.undone) {
        rep.undone = true;
        if (rep.mode === 'patrimonio') {
          state.patrimonySnapshots.forEach((p) => {
            if (p.committedBatchId === rep.batchId) {
              p.committedBatchId = null;
            }
          });
        } else {
          state.importRows.forEach((r) => {
            if (r.committedBatchId === rep.batchId) {
              r.committedBatchId = null;
            }
          });
        }
        const batchEntry = state.importBatches.find((b) => b.id === rep.batchId);
        if (batchEntry) {
          batchEntry.status = `Revertido por compensação (${rep.newImported} novas, ${rep.linksApplied} vínculos)`;
        }
      }
      renderApp();
      showToast('Lote revertido com segurança preservando a distinção entre novas entradas e vínculos.');
    }
  });

  // Atualização em tempo real de campos de texto/número/data SEM destruir o DOM (corrige P1-4!)
  document.addEventListener('input', (event) => {
    const el = event.target;

    if (el.getAttribute('data-inv-filter') === 'search') {
      state.invSearch = el.value;
      const filtered = getFilteredInventory();
      const countEl = document.querySelector('[data-live="inv-filter-count"]');
      if (countEl) countEl.textContent = `${numFormatter.format(filtered.length)} de ${numFormatter.format(state.inventory.length)}`;
      const resultsArea = document.getElementById('inventory-results-area');
      if (resultsArea) resultsArea.innerHTML = renderInventoryResultsInner(filtered);
      return;
    }

    if (el.hasAttribute('data-acq-field') && el.tagName === 'INPUT' && el.type !== 'radio' && el.type !== 'checkbox') {
      state.acqWizard[el.getAttribute('data-acq-field')] = el.value;
      refreshLiveFormOutputs();
      return;
    }

    if (el.hasAttribute('data-comp-idx') && el.tagName === 'INPUT') {
      const idx = Number(el.getAttribute('data-comp-idx'));
      const field = el.getAttribute('data-comp-field');
      const comp = state.acqWizard.components[idx];
      if (!comp) return;
      if (field === 'manualCents') comp.manualCents = parseReaisToCents(el.value) || 0;
      else if (field === 'weight') comp.weight = Number(el.value) || 1;
      else comp[field] = el.value;
      refreshLiveFormOutputs();
      return;
    }

    if (el.hasAttribute('data-sale-field') && el.tagName === 'INPUT') {
      state.saleWizard[el.getAttribute('data-sale-field')] = el.value;
      refreshLiveFormOutputs();
      return;
    }

    if (el.hasAttribute('data-trade-field') && el.tagName === 'INPUT') {
      state.tradeWizard[el.getAttribute('data-trade-field')] = el.value;
      refreshLiveFormOutputs();
      return;
    }

    if (el.hasAttribute('data-trecv-idx') && el.tagName === 'INPUT') {
      const idx = Number(el.getAttribute('data-trecv-idx'));
      const field = el.getAttribute('data-trecv-field');
      if (state.tradeWizard.received[idx]) {
        state.tradeWizard.received[idx][field] = el.value;
      }
    }
  });

  // Change: somente controles estruturais (select / radio / checkbox) re-renderizam (P1-4!)
  document.addEventListener('change', (event) => {
    const el = event.target;

    if (el.hasAttribute('data-theme-select')) {
      applyTheme(el.value);
      showToast(`Tema alterado para ${el.options[el.selectedIndex].text}.`);
      return;
    }

    if (el.hasAttribute('data-ui-state-select')) {
      state.uiState = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-dash-filter')) {
      const f = el.getAttribute('data-dash-filter');
      if (f === 'period') state.dashPeriod = el.value;
      if (f === 'source') state.dashSource = el.value;
      if (f === 'category') state.dashCategory = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-ranking-metric')) {
      state.rankingMetric = el.value;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-ranking-min-sample')) {
      state.rankingMinSample = el.checked;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-toggle-personal-assets')) {
      state.showPersonalAssets = el.checked;
      renderApp();
      return;
    }

    if (el.hasAttribute('data-inv-filter') && el.tagName === 'SELECT') {
      const f = el.getAttribute('data-inv-filter');
      if (f === 'status') state.invStatus = el.value;
      if (f === 'category') state.invCategory = el.value;
      if (f === 'age') state.invAge = el.value;
      if (f === 'origin') state.invOrigin = el.value;
      renderApp();
      return;
    }

    // Campos de texto/número/data NÃO chamam renderApp() em change (preserva clique imediato em Avançar!)
    if (el.hasAttribute('data-acq-field')) {
      const field = el.getAttribute('data-acq-field');
      state.acqWizard[field] = el.value;
      if (field === 'costMode' && el.value === 'pendente') {
        state.acqWizard.allocationMode = 'pendente';
      } else if (field === 'costMode' && el.value === 'conhecido' && state.acqWizard.allocationMode === 'pendente') {
        state.acqWizard.allocationMode = 'proporcional';
      }
      if (el.tagName === 'SELECT' || el.type === 'radio' || el.type === 'checkbox') {
        renderApp();
      } else {
        refreshLiveFormOutputs();
      }
      return;
    }

    if (el.hasAttribute('data-comp-idx')) {
      const idx = Number(el.getAttribute('data-comp-idx'));
      const field = el.getAttribute('data-comp-field');
      const comp = state.acqWizard.components[idx];
      if (!comp) return;
      if (field === 'manualCents') comp.manualCents = parseReaisToCents(el.value) || 0;
      else if (field === 'weight') comp.weight = Number(el.value) || 1;
      else comp[field] = el.value;
      if (el.tagName === 'SELECT') {
        // Nenhuma reestruturação necessária, mas mantém estado atualizado sem perder foco
      } else {
        refreshLiveFormOutputs();
      }
      return;
    }

    if (el.hasAttribute('data-sale-field')) {
      const field = el.getAttribute('data-sale-field');
      state.saleWizard[field] = el.value;
      if (field === 'itemId') {
        const it = state.inventory.find((i) => i.id === el.value);
        if (it && it.announcedPriceCents) {
          state.saleWizard.grossReais = centsToInput(it.announcedPriceCents);
        }
        renderApp();
      } else if (el.tagName !== 'SELECT') {
        refreshLiveFormOutputs();
      }
      return;
    }

    if (el.hasAttribute('data-trade-field')) {
      const field = el.getAttribute('data-trade-field');
      state.tradeWizard[field] = el.value;
      if (field === 'bootDirection' || field === 'bootStatus') {
        renderApp();
      }
      return;
    }

    if (el.hasAttribute('data-trecv-idx')) {
      const idx = Number(el.getAttribute('data-trecv-idx'));
      const field = el.getAttribute('data-trecv-field');
      if (state.tradeWizard.received[idx]) {
        state.tradeWizard.received[idx][field] = el.value;
      }
      return;
    }

    if (el.hasAttribute('data-imp-mode')) {
      state.importMode = el.value;
      const compat = getCompatibleImportFiles(state.importMode);
      const alreadyHasCompat = compat.some((f) => state.importSelectedFiles.includes(f.id));
      if (!alreadyHasCompat) {
        state.importSelectedFiles.push(...compat.map((f) => f.id));
      }
      renderApp();
      return;
    }

    if (el.hasAttribute('data-imp-file')) {
      const fid = el.getAttribute('data-imp-file');
      if (el.checked) {
        if (!state.importSelectedFiles.includes(fid)) state.importSelectedFiles.push(fid);
      } else {
        state.importSelectedFiles = state.importSelectedFiles.filter((id) => id !== fid);
      }
      renderApp();
      return;
    }

    if (el.hasAttribute('data-imp-select-row')) {
      const row = state.importRows.find((r) => r.id === el.getAttribute('data-imp-select-row'));
      if (row && isRowSelectableForImport(row)) {
        row.selected = el.checked;
        renderApp();
      }
      return;
    }

    if (el.hasAttribute('data-pat-toggle')) {
      const p = state.patrimonySnapshots.find((s) => s.id === el.getAttribute('data-pat-toggle'));
      if (p && !p.committedBatchId) {
        p.include = el.checked;
        renderApp();
      }
    }
  });

  // Formulários
  document.addEventListener('submit', (event) => {
    const form = event.target;
    event.preventDefault();

    if (form.id === 'quick-search-form') {
      const input = document.getElementById('quick-search-input');
      state.invSearch = input ? input.value : '';
      state.invStatus = 'Todos';
      state.invCategory = 'Todas';
      state.drilldownScope = null;
      navigate('estoque');
      return;
    }

    if (form.id === 'item-price-form') {
      const id = form.getAttribute('data-item-price-id');
      const item = state.inventory.find((i) => i.id === id);
      const val = parseReaisToCents(form.elements.price.value);
      if (item && val !== null) {
        item.announcedPriceCents = val;
        item.priceHistory.unshift({
          date: DATA.meta.dataReferencia,
          priceCents: val,
          reason: 'Alteração simulada no protótipo (lucro realizado preservado)',
        });
        renderApp();
        showToast(`Preço anunciado atualizado para ${formatBRL(val)} e registrado no histórico.`);
      } else {
        showToast('Informe um valor válido em reais, por exemplo 1150,00.');
      }
      return;
    }

    if (form.id === 'imp-edit-form') {
      const id = form.getAttribute('data-imp-edit-id');
      const row = state.importRows.find((r) => r.id === id);
      if (row) {
        // Preserva row.id, row.fileId, row.sourceRef e row.originalProduct!
        row.normalizedProduct = form.elements.product.value.trim() || row.originalProduct;
        const costRaw = form.elements.cost.value.trim();
        row.unitCostCents = costRaw === '' ? null : parseReaisToCents(costRaw);
        const qtyRaw = form.elements.qty.value.trim();
        row.quantity = qtyRaw === '' ? null : Math.max(1, parseInt(qtyRaw, 10));
        row.classification = form.elements.classification.value;
        row.zeroCostConfirmed = Boolean(form.elements.confirmZeroCost && form.elements.confirmZeroCost.checked);
        if (form.elements.resolveDivergence) {
          row.divergenceResolved = Boolean(form.elements.resolveDivergence.checked);
        }
        if (row.isSimilarConflict && form.elements.conflictAction) {
          row.conflictAction = form.elements.conflictAction.value;
        }
        if (form.elements.linkedTargetId) {
          const chosenId = form.elements.linkedTargetId.value;
          if (chosenId) {
            const match = getImportLinkTargetOptions().find((t) => t.id === chosenId);
            row.linkedTargetId = chosenId;
            row.linkedTargetLabel = match ? match.label : chosenId;
          } else if (row.conflictAction === 'vincular') {
            row.linkedTargetId = row.suggestedTargetId || 'VN-2026-10';
            row.linkedTargetLabel = row.suggestedTargetLabel || 'VN-2026-10 · Venda avulsa SSD + Gabinete (Lote AQ-2026-01)';
          } else {
            row.linkedTargetId = null;
            row.linkedTargetLabel = null;
          }
        } else if (row.isSimilarConflict && row.conflictAction === 'vincular' && !row.linkedTargetId) {
          row.linkedTargetId = row.suggestedTargetId || 'VN-2026-10';
          row.linkedTargetLabel = row.suggestedTargetLabel || 'VN-2026-10 · Venda avulsa SSD + Gabinete (Lote AQ-2026-01)';
        }

        // Recalcula estado sem liberar venda histórica com pendência ou conflito não resolvido
        if (row.isSimilarConflict && row.conflictAction === 'pendente') {
          row.issueType = 'conflict_similar';
          row.issueLabel = 'Conflito · Decisão obrigatória';
          row.selected = false;
        } else if (row.isSimilarConflict && row.conflictAction === 'ignorar') {
          row.issueType = 'conflict_similar';
          row.issueLabel = 'Conflito ignorado';
          row.classification = 'Ignorado (conflito)';
          row.linkedTargetId = null;
          row.linkedTargetLabel = null;
          row.selected = false;
        } else if (getRowEffectKind(row) === 'link' && row.linkedTargetId) {
          row.issueType = 'ok';
          row.issueLabel = `Vínculo → ${row.linkedTargetId}`;
          if (row.classification === 'Conflito por similaridade') row.classification = 'Vínculo a registro existente';
          row.selected = true;
        } else if (row.mode === 'estoque' && row.quantity !== null && row.quantity >= 1 && (row.unitCostCents !== 0 || row.zeroCostConfirmed)) {
          // Estoque inicial (CA-31): unidade com custo desconhecido permanece elegível e sinalizada
          row.issueType = row.unitCostCents === null ? 'missing_fields' : 'ok';
          row.issueLabel = row.unitCostCents === null ? 'Custo/data desconhecidos (CA-31)' : 'Pronta (unidade física)';
          row.selected = row.classification !== 'Ignorado';
        } else if (row.unitCostCents === 0 && !row.zeroCostConfirmed) {
          row.issueType = 'zero_cost';
          row.issueLabel = 'Custo R$ 0,00 (confirmar zero)';
          row.selected = false;
        } else if (row.unitCostCents === null || row.quantity === null) {
          row.issueType = 'missing_fields';
          row.issueLabel = 'Ausência (campos vazios)';
          row.selected = false;
        } else if (row.issueType === 'divergence' && !row.divergenceResolved) {
          row.issueLabel = 'Divergência pendente de confirmação';
          row.selected = false;
        } else {
          row.issueType = 'ok';
          row.issueLabel =
            row.isSimilarConflict && row.conflictAction === 'distinta'
              ? 'Corrigida · Ocorrência distinta'
              : 'Corrigida na prévia';
          row.selected = isRowSelectableForImport(row);
        }

        closeModal(true);
        renderApp();
        showToast(`Linha ${row.id} atualizada preservando identidade e regras de validação.`);
      }
      return;
    }

    if (form.id === 'cancel-res-form') {
      const id = form.getAttribute('data-cancel-res-id');
      const action = form.elements.depositAction.value;
      const reason = form.elements.reason.value.trim();
      const res = state.reservations.find((r) => r.id === id);
      if (res) {
        const item = state.inventory.find((i) => i.id === res.itemId);
        if (item) {
          item.status = 'Disponível';
          item.statusTone = 'gain';
          item.availableForSale = true;
          item.movements.unshift({
            date: DATA.meta.dataReferencia,
            type: 'Cancelamento de reserva',
            detail: `${res.id} cancelada (${action === 'devolver' ? 'sinal devolvido ao caixa' : 'retenção fundamentada'}): ${reason}.`,
          });
        }
        state.reservations = state.reservations.filter((r) => r.id !== id);
        closeModal(true);
        renderApp();
        showToast(`Reserva ${res.id} cancelada (${action === 'devolver' ? 'saída de caixa registrada' : 'retenção fundamentada'}). Item liberado.`);
      }
    }
  });

  // Teclado global: Escape e ciclo Tab / Shift+Tab presos no modal aberto (P1-5)
  document.addEventListener('keydown', (event) => {
    const backdrop = document.getElementById('modal-backdrop');
    const modalOpen = backdrop && !backdrop.hidden;
    if (!modalOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal(true);
      return;
    }

    if (event.key === 'Tab') {
      const dialog = document.getElementById('modal-dialog');
      const focusables = getModalFocusableElements();
      if (focusables.length === 0) {
        event.preventDefault();
        if (dialog) dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement;

      if (event.shiftKey) {
        if (current === first || !dialog.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (current === last || !dialog.contains(current)) {
          event.preventDefault();
          first.focus();
        }
      }
    }
  });

  window.addEventListener('hashchange', () => syncRouteFromHash(false));

  initTheme();
  syncRouteFromHash(true);
})();
