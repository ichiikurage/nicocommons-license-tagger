// background.js
// -----------------------------------------------------------------------
// content.js から届いた「素材ID ⇔ ライセンスコード」の対応関係を保存し、
// chrome.downloads.onDeterminingFilename でダウンロード時のファイル名に
// ライセンスコードを付与する。
// -----------------------------------------------------------------------

const STORAGE_KEY = 'nicoCommonsLicenseMap';

const ENTRY_TTL_MS = 30 * 60 * 1000;

const WORK_ID_PATTERN = /^nc\d+$/;

const LICENSE_CODE_PATTERN =
  /^\[[AIN]-[RO]-[RO]-[ONR]{2}-[ONR]{2}\]$/;

const COMMONS_ORIGIN = 'https://commons.nicovideo.jp';

/**
 * storageからライセンス情報マップを取得。
 */
async function loadLicenseMap() {
  const result =
    await chrome.storage.local.get(STORAGE_KEY);

  return result[STORAGE_KEY] || {};
}

/**
 * storageへライセンス情報マップを保存。
 */
async function saveLicenseMap(map) {
  await chrome.storage.local.set({
    [STORAGE_KEY]: map,
  });
}

/**
 * 期限切れエントリを削除。
 */
function pruneExpired(map) {
  const now = Date.now();
  const pruned = {};

  for (const [workId, entry] of Object.entries(map)) {
    if (!entry) {
      continue;
    }

    if (
      typeof entry.timestamp !== 'number' ||
      now - entry.timestamp < 0 ||
      now - entry.timestamp >= ENTRY_TTL_MS
    ) {
      continue;
    }

    if (!WORK_ID_PATTERN.test(workId)) {
      continue;
    }

    pruned[workId] = entry;
  }

  return pruned;
}

/**
 * licenseCodeが正しい形式か確認。
 */
function isValidLicenseCode(licenseCode) {
  return (
    typeof licenseCode === 'string' &&
    LICENSE_CODE_PATTERN.test(licenseCode)
  );
}

/**
 * pageUrlを検証・正規化。
 *
 * ライセンスページ以外のURLを保存しない。
 */
function normalizeAgreementUrl(pageUrl, expectedWorkId) {
  if (
    typeof pageUrl !== 'string' ||
    !pageUrl
  ) {
    return null;
  }

  try {
    const url = new URL(pageUrl);

    if (url.origin !== COMMONS_ORIGIN) {
      return null;
    }

    const match =
      url.pathname.match(
        /^\/works\/agreement\/(nc\d+)(?:\/)?$/
      );

    if (!match) {
      return null;
    }

    const workId = match[1];

    if (workId !== expectedWorkId) {
      return null;
    }

    // クエリやhashを除外して素材ページそのものを保存
    return (
      url.origin +
      url.pathname
    );

  } catch {
    return null;
  }
}

/**
 * content.jsからライセンス情報を受信。
 */
chrome.runtime.onMessage.addListener(
  (message, sender, sendResponse) => {
    if (
      !message ||
      message.type !==
        'NICO_COMMONS_LICENSE_INFO'
    ) {
      return;
    }

    (async () => {
      try {
        // Content Scriptからのメッセージであることを確認
        if (
          !sender.tab ||
          typeof sender.tab.url !== 'string'
        ) {
          throw new Error(
            '送信元タブを確認できません。'
          );
        }

        const workId = message.workId;

        if (
          typeof workId !== 'string' ||
          !WORK_ID_PATTERN.test(workId)
        ) {
          throw new Error(
            '不正なworkIdです。'
          );
        }

        const licenseCode =
          message.licenseCode;

        if (
          !isValidLicenseCode(licenseCode)
        ) {
          throw new Error(
            '不正なlicenseCodeです。'
          );
        }

        // 作品名・作者名は任意。文字列でなければ無視する。
        const title =
          typeof message.title === 'string' &&
          message.title.trim()
            ? message.title.trim().slice(0, 200)
            : null;

        const author =
          typeof message.author === 'string' &&
          message.author.trim()
            ? message.author.trim().slice(0, 200)
            : null;

        /**
         * message.pageUrlだけを信用せず、
         * sender.tab.urlも同時に確認する。
         */
        const pageUrl =
          normalizeAgreementUrl(
            message.pageUrl,
            workId
          );

        const senderUrl =
          normalizeAgreementUrl(
            sender.tab.url,
            workId
          );

        if (!pageUrl || !senderUrl) {
          throw new Error(
            '不正なニコニ・コモンズ同意ページです。'
          );
        }

        const map =
          pruneExpired(
            await loadLicenseMap()
          );

        map[workId] = {
          licenseCode,
          title,
          author,
          pageUrl,
          timestamp: Date.now(),
        };

        await saveLicenseMap(map);

        sendResponse({
          ok: true,
        });

      } catch (error) {
        console.warn(
          '[ニコニ・コモンズ ライセンスコード付与] ' +
          'ライセンス情報を保存できませんでした:',
          error
        );

        sendResponse({
          ok: false,
          error: String(error),
        });
      }
    })();

    return true;
  }
);

/**
 * 文字列から素材IDを抽出。
 *
 * 「どこかにnc数字があればOK」ではなく、
 * nc + 数字のまとまりを取得する。
 */
function extractWorkIdFromText(text) {
  if (
    typeof text !== 'string' ||
    !text
  ) {
    return null;
  }

  const matches =
    text.match(/(?:^|[^a-zA-Z])nc\d+(?!\d)/gi);

  if (!matches || matches.length === 0) {
    return null;
  }

  for (const candidate of matches) {
    const workId =
      candidate.replace(
        /^[^a-zA-Z]*/,
        ''
      );

    if (
      WORK_ID_PATTERN.test(workId)
    ) {
      return workId;
    }
  }

  return null;
}

/**
 * ファイル名に使用できない文字を置換。
 */
function sanitizeForFilename(text) {
  return String(text).replace(
    /[\\/:*?"<>|]/g,
    '_'
  );
}

/**
 * ファイル名へライセンスコードを付与。
 *
 * '/' と '\' の両方を考慮する。
 */
function insertLicenseCodeIntoFilename(
  filename,
  licenseCode
) {
  const safeCode =
    sanitizeForFilename(
      licenseCode
    );

  const lastSlash = Math.max(
    filename.lastIndexOf('/'),
    filename.lastIndexOf('\\')
  );

  const dir =
    lastSlash >= 0
      ? filename.slice(
          0,
          lastSlash + 1
        )
      : '';

  const base =
    lastSlash >= 0
      ? filename.slice(
          lastSlash + 1
        )
      : filename;

  // Windowsの特殊な相対パス等を想定し、
  // 空のファイル名には無理に加工しない。
  if (!base) {
    return filename;
  }

  const lastDot =
    base.lastIndexOf('.');

  let newBase;

  if (
    lastDot > 0 &&
    lastDot < base.length - 1
  ) {
    const namePart =
      base.slice(0, lastDot);

    const extPart =
      base.slice(lastDot);

    newBase =
      `${namePart}_${safeCode}${extPart}`;

  } else {
    newBase =
      `${base}_${safeCode}`;
  }

  return dir + newBase;
}

/**
 * URLから素材IDを抽出。
 */
function extractWorkIdFromUrl(urlText) {
  if (
    typeof urlText !== 'string' ||
    !urlText
  ) {
    return null;
  }

  try {
    const url =
      new URL(urlText);

    const pathMatch =
      url.pathname.match(
        /\/(nc\d+)(?:\/|$)/i
      );

    if (pathMatch) {
      const workId =
        pathMatch[1].toLowerCase();

      if (
        WORK_ID_PATTERN.test(workId)
      ) {
        return workId;
      }
    }
  } catch {
    // URLでない場合は通常の文字列検索へ
  }

  return extractWorkIdFromText(
    urlText
  );
}

/**
 * downloadItemから素材IDを探す。
 *
 * 優先順位：
 * 1. filename
 * 2. finalUrl
 * 3. url
 *
 * filenameに素材IDが含まれているケースを最優先する。
 */
function findWorkIdForDownload(
  downloadItem
) {
  const candidates = [
    downloadItem.filename,
    downloadItem.finalUrl,
    downloadItem.url,
  ];

  for (const candidate of candidates) {
    const workId =
      extractWorkIdFromUrl(candidate);

    if (workId) {
      return workId;
    }
  }

  return null;
}

/**
 * referrerから「完全に一致する同意ページ」の素材IDを取得。
 *
 * startsWith()ではなく、origin + pathnameを比較する。
 */
function extractWorkIdFromReferrer(
  referrer
) {
  if (
    typeof referrer !== 'string' ||
    !referrer
  ) {
    return null;
  }

  try {
    const url =
      new URL(referrer);

    if (
      url.origin !== COMMONS_ORIGIN
    ) {
      return null;
    }

    const match =
      url.pathname.match(
        /^\/works\/agreement\/(nc\d+)(?:\/)?$/i
      );

    if (!match) {
      return null;
    }

    const workId =
      match[1].toLowerCase();

    return WORK_ID_PATTERN.test(
      workId
    )
      ? workId
      : null;

  } catch {
    return null;
  }
}

/**
 * ファイル名に使える形へ整える。
 *
 * 禁止文字の置換に加えて、前後の空白と末尾のドットを取り除く。
 */
function sanitizeNamePart(text, maxLength) {
  return sanitizeForFilename(text)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, maxLength);
}

/**
 * 標準形式のファイル名を組み立てる。
 *
 * {素材ID}_{作品名}@{作者名}_[ライセンスコード].{拡張子}
 * 作者名が無ければ @{作者名} は付けない。
 * 元のファイル名からは拡張子だけを引き継ぐ。
 */
function buildStandardFilename(
  filename,
  workId,
  entry
) {
  const lastSlash = Math.max(
    filename.lastIndexOf('/'),
    filename.lastIndexOf('\\')
  );

  const dir =
    lastSlash >= 0
      ? filename.slice(0, lastSlash + 1)
      : '';

  const base =
    lastSlash >= 0
      ? filename.slice(lastSlash + 1)
      : filename;

  if (!base) {
    return filename;
  }

  const lastDot = base.lastIndexOf('.');

  const ext =
    lastDot > 0 && lastDot < base.length - 1
      ? base.slice(lastDot)
      : '';

  const title = sanitizeNamePart(entry.title, 60);

  if (!title) {
    return filename;
  }

  let newBase = `${workId}_${title}`;

  if (entry.author) {
    const author = sanitizeNamePart(entry.author, 40);
    if (author) {
      newBase += `@${author}`;
    }
  }

  newBase += `_${entry.licenseCode}`;

  return dir + newBase + ext;
}

/**
 * ダウンロード対象に対応するライセンス情報を取得。
 *
 * 重要：
 *
 * まず素材IDを特定して、そのIDに紐付いたライセンスを使う。
 *
 * 素材IDを取得できない場合のみ、同意ページをreferrerとする
 * フォールバックを使用する。
 *
 * 戻り値は { workId, entry } 。見つからなければnull。
 */
async function findEntryForDownload(
  downloadItem
) {
  let map =
    await loadLicenseMap();

  const cleaned =
    pruneExpired(map);

  if (
    Object.keys(cleaned).length !==
    Object.keys(map).length
  ) {
    await saveLicenseMap(cleaned);
  }

  map = cleaned;

  if (
    Object.keys(map).length === 0
  ) {
    return null;
  }

  // ------------------------------------------------------------
  // 1. 素材IDによる一致を最優先
  // ------------------------------------------------------------

  const workId =
    findWorkIdForDownload(
      downloadItem
    );

  if (
    workId &&
    map[workId] &&
    isValidLicenseCode(
      map[workId].licenseCode
    )
  ) {
    return { workId, entry: map[workId] };
  }

  // ------------------------------------------------------------
  // 2. 素材IDを取得できない場合のみreferrerを使用
  // ------------------------------------------------------------

  const referrerWorkId =
    extractWorkIdFromReferrer(
      downloadItem.referrer
    );

  if (
    referrerWorkId &&
    map[referrerWorkId] &&
    isValidLicenseCode(
      map[referrerWorkId].licenseCode
    )
  ) {
    return {
      workId: referrerWorkId,
      entry: map[referrerWorkId],
    };
  }

  return null;
}

/**
 * ダウンロード開始時のファイル名決定。
 */
chrome.downloads.onDeterminingFilename.addListener(
  (downloadItem, suggest) => {
    (async () => {
      try {
        const found =
          await findEntryForDownload(
            downloadItem
          );

        if (!found) {
          // 対応するライセンス情報がなければ
          // Chrome本来のファイル名を使用
          suggest();
          return;
        }

        const { workId, entry } = found;
        const licenseCode = entry.licenseCode;

        // 既に同じコードが付いている場合は
        // 二重付与しない。
        if (
          downloadItem.filename.includes(
            licenseCode
          )
        ) {
          suggest();
          return;
        }

        // 作品名が取れている場合は標準形式の名前にする。
        // 取れていない場合は従来通りコードの付与のみ。
        const newFilename = entry.title
          ? buildStandardFilename(
              downloadItem.filename,
              workId,
              entry
            )
          : insertLicenseCodeIntoFilename(
              downloadItem.filename,
              licenseCode
            );

        suggest({
          filename: newFilename,
          conflictAction: 'uniquify',
        });

      } catch (error) {
        console.error(
          '[ニコニ・コモンズ ライセンスコード付与] エラー:',
          error
        );

        // エラー時は元のファイル名を維持
        suggest();
      }
    })();

    return true;
  }
);