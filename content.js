// content.js
// -----------------------------------------------------------------------
// ニコニ・コモンズの利用許諾ページ（/works/agreement/ncXXXXXX）を解析し、
// 5項目のライセンス条件から「ライセンスコード」を生成して
// background.js へ送信するコンテンツスクリプト。
// -----------------------------------------------------------------------

(() => {
  'use strict';

  const WORK_ID_PATTERN = /^nc\d+$/;
  const WORK_PATH_PATTERN = /^\/works\/agreement\/(nc\d+)(?:\/)?$/;

  // 直前に正常送信できたライセンスコード
  let lastSentCode = null;

  // 現在送信中のコード。
  // MutationObserverによる同時多発送信を防ぐ。
  let sendingCode = null;

  let debounceTimer = null;

  // 現在解析対象として認識している素材ID
  let currentWorkId = null;

  /**
   * 「必須 / 任意」 → R / O
   */
  function mapRequiredOptional(text) {
    if (!text) return '?';

    const normalized = text.replace(/\s+/g, '');

    if (normalized.includes('必須')) return 'R';
    if (normalized.includes('任意')) return 'O';

    return '?';
  }

  /**
   * 「OK / NG / 要連絡」 → O / N / R
   */
  function mapOkNgContact(text) {
    if (!text) return '?';

    const normalized = text.replace(/\s+/g, '');

    if (normalized === 'OK') return 'O';
    if (normalized === 'NG') return 'N';
    if (normalized === '要連絡') return 'R';

    return '?';
  }

  /**
   * 利用許可範囲 → A / I / N
   */
  function mapScope(text) {
    if (!text) return '?';

    const normalized = text.replace(/\s+/g, '');

    if (normalized.includes('どこでも')) return 'A';
    if (normalized.includes('インターネット全般')) return 'I';
    if (normalized.includes('ニコニコ関連サービスのみ')) return 'N';

    return '?';
  }

  /**
   * value側セルからテキストを取得。
   *
   * <strong> がある場合は優先するが、
   * DOM構造が変わった場合にはセル全体を使用する。
   */
  function extractValueText(valueEl) {
    const strongEl = valueEl.querySelector('strong');

    const text = strongEl
      ? strongEl.textContent
      : valueEl.textContent;

    return (text || '').trim();
  }

  /**
   * 「個人：OK、法人：要連絡」のような構造から
   * 個人・法人それぞれを判定する。
   *
   * DOM構造への依存を減らすため、最終的にはセル全体の
   * 正規表現による解析を優先する。
   */
  function parsePersonalCorporate(valueEl) {
    const fullText = (valueEl.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();

    let personal = '?';
    let corporate = '?';

    const personalMatch = fullText.match(
      /個人\s*[：:]\s*(OK|NG|要連絡)/
    );

    const corporateMatch = fullText.match(
      /法人\s*[：:]\s*(OK|NG|要連絡)/
    );

    if (personalMatch) {
      personal = mapOkNgContact(personalMatch[1]);
    }

    if (corporateMatch) {
      corporate = mapOkNgContact(corporateMatch[1]);
    }

    return personal + corporate;
  }

  /**
   * ページ内のライセンス情報を取得する。
   */
  function parseLicenseInfo() {
    const info = {
      scope: null,
      parentChild: null,
      credit: null,
      monetization: null,
      commercial: null,
    };

    const rows = document.querySelectorAll(
      'table.generalTable tr'
    );

    rows.forEach((row) => {
      const labelEl = row.querySelector(
        'th .label p, th'
      );

      const valueEl = row.querySelector('td');

      if (!labelEl || !valueEl) {
        return;
      }

      const label = (labelEl.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();

      const valueText = extractValueText(valueEl);

      if (label.includes('利用許可範囲')) {
        info.scope = mapScope(valueText);

      } else if (
        label.includes('ニコニコ投稿時の親子登録')
      ) {
        info.parentChild =
          mapRequiredOptional(valueText);

      } else if (label.includes('権利表記')) {
        info.credit =
          mapRequiredOptional(valueText);

      } else if (
        label.includes('動画配信サイトでの収益化')
      ) {
        info.monetization =
          parsePersonalCorporate(valueEl);

      } else if (label.includes('営利利用')) {
        info.commercial =
          parsePersonalCorporate(valueEl);
      }
    });

    return info;
  }

  /**
   * ライセンスコードを生成する。
   */
  function buildLicenseCode(info) {
    const parts = [
      info.scope,
      info.parentChild,
      info.credit,
      info.monetization,
      info.commercial,
    ];

    if (
      parts.some(
        (part) =>
          !part ||
          part.includes('?')
      )
    ) {
      return null;
    }

    const licenseCode = `[${parts.join('-')}]`;

    // 想定フォーマットを最後に検証
    if (
      !/^\[[AIN]-[RO]-[RO]-[ONR]{2}-[ONR]{2}\]$/.test(
        licenseCode
      )
    ) {
      return null;
    }

    return licenseCode;
  }

  /**
   * 対象素材のカードから作品名と作者名を取得。
   *
   * 利用許諾ページ上部の「対象素材」カード内に
   * <p class="title">作品名</p> と
   * <span class="userName">作者名</span> がある。
   * 見つからない場合はnullを返し、呼び出し側は
   * ライセンスコードのみの従来動作にフォールバックする。
   */
  function parseMaterialMeta() {
    const titleEl = document.querySelector(
      '.targetMaterial .title'
    );
    const authorEl = document.querySelector(
      '.targetMaterial .userName'
    );

    const title =
      (titleEl?.textContent || '').trim() || null;
    const author =
      (authorEl?.textContent || '').trim() || null;

    return { title, author };
  }

  /**
   * 現在のURLから素材IDを取得。
   */
  function getWorkId() {
    const pathname = location.pathname;

    const match = pathname.match(WORK_PATH_PATTERN);

    if (!match) {
      return null;
    }

    const workId = match[1];

    return WORK_ID_PATTERN.test(workId)
      ? workId
      : null;
  }

  /**
   * ライセンス情報を解析してbackgroundへ送信。
   *
   * 重要：
   * sendMessage成功前には lastSentCode を更新しない。
   * これにより送信失敗時に再送できる。
   */
  async function analyzeAndSend() {
    const workId = getWorkId();

    if (!workId) {
      return;
    }

    // URLが変わった場合は別素材として扱う
    if (currentWorkId !== workId) {
      currentWorkId = workId;
      lastSentCode = null;
      sendingCode = null;
    }

    const info = parseLicenseInfo();
    const licenseCode = buildLicenseCode(info);

    // ページの描画が完了していない
    if (!licenseCode) {
      return;
    }

    const meta = parseMaterialMeta();

    // コードだけでなく作品名・作者名の変化も再送対象にする
    const sentKey = [
      licenseCode,
      meta.title ?? '',
      meta.author ?? '',
    ].join('|');

    // 正常送信済み
    if (sentKey === lastSentCode) {
      return;
    }

    // 同じ内容を現在送信中
    if (sentKey === sendingCode) {
      return;
    }

    sendingCode = sentKey;

    try {
      await chrome.runtime.sendMessage({
        type: 'NICO_COMMONS_LICENSE_INFO',
        workId,
        licenseCode,
        title: meta.title,
        author: meta.author,
        pageUrl: location.href,
      });

      // 送信成功後にのみキャッシュを更新
      lastSentCode = sentKey;

    } catch (error) {
      // 送信失敗時は再試行できるようにする
      console.debug(
        '[ニコニ・コモンズ ライセンスコード付与] ' +
        'ライセンス情報の送信に失敗しました。',
        error
      );

    } finally {
      sendingCode = null;
    }
  }

  function scheduleAnalyze() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      analyzeAndSend();
    }, 200);
  }

  /**
   * URL変更を検知した場合の処理。
   *
   * Content ScriptのIsolated Worldではページ側の
   * pushStateを直接確実にフックできるとは限らないため、
   * history APIの上書きには依存しない。
   *
   * MutationObserver / popstate / ダウンロードクリック時の
   * 再解析を組み合わせる。
   */
  function handlePossibleUrlChange() {
    const workId = getWorkId();

    if (workId !== currentWorkId) {
      currentWorkId = workId;
      lastSentCode = null;
      sendingCode = null;
      scheduleAnalyze();
    }
  }

  // 初回解析
  analyzeAndSend();

  // ページロード完了時に再解析
  window.addEventListener(
    'load',
    analyzeAndSend,
    { once: true }
  );

  /**
   * DOM変更監視。
   *
   * characterDataは監視しない。
   * ライセンス情報の描画に必要なchildList変更を中心に監視する。
   */
  const observer = new MutationObserver(
    (mutations) => {
      let relevantChange = false;

      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          relevantChange = true;
          break;
        }
      }

      if (!relevantChange) {
        return;
      }

      handlePossibleUrlChange();
      scheduleAnalyze();
    }
  );

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  /**
   * 戻る・進むによるURL変更。
   */
  window.addEventListener(
    'popstate',
    handlePossibleUrlChange
  );

  /**
   * ダウンロードボタン押下時に再解析。
   *
   * SPAのURL変更をhistory hookに依存しないため、
   * ダウンロード直前にも最新状態を取得する。
   */
  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;

      if (!(target instanceof Element)) {
        return;
      }

      const button = target.closest('button, a');

      if (!button) {
        return;
      }

      const text = (
        button.textContent || ''
      ).replace(/\s+/g, '');

      if (text.includes('ダウンロード')) {
        analyzeAndSend();
      }
    },
    true
  );
})();