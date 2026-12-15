(function () {
  const SEARCH_INTERVAL_MS = 1000;
  const RELOAD_TIMEOUT_MS = 60000;
  const ALLOWED_PATHS = ['/home', '/i/history', '/notifications', '/notifications/mentions', '/notifications/verified'];
  // Prefix-based paths, e.g. /i/trending/123 or bookmark folders /i/bookmarks/123
  const ALLOWED_PREFIXES = ['/i/trending', '/i/bookmarks'];
  // Searchable items: posts, and people (followers / following lists)
  const ITEM_SELECTOR = '[data-testid="tweet"], [data-testid="UserCell"]';
  // /handle, /handle/with_replies, /handle/media, ... (handles: 1-15 chars of [A-Za-z0-9_])
  const PROFILE_PATH_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/(with_replies|highlights|articles|media|likes|superfollows|verified_followers|followers|following|followers_you_follow))?$/;
  // Top-level X routes that look like a handle but are not profiles
  const RESERVED_TOP_LEVEL_PATHS = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings', 'search', 'compose',
    'login', 'logout', 'signup', 'tos', 'privacy', 'jobs', 'bookmarks', 'lists', 'communities',
    'premium', 'premium_sign_up', 'verified', 'account', 'hashtag', 'intent', 'share', 'download',
    'grok', 'jf', 'about', 'help', 'flow', 'oauth', 'following', 'followers', 'topics', 'spaces',
  ]);
  let searchQuery = '';
  let paused = false;
  let timerID = null;
  let resumeFromElement = null;
  let debounceTimeout = null;

  // Search bar control (the magnifier icon doubles as Search / Pause / Resume)
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const FALLBACK_SEARCH_ICON = '<path d="M10.25 3.75c-3.59 0-6.5 2.91-6.5 6.5s2.91 6.5 6.5 6.5c1.795 0 3.419-.726 4.596-1.904 1.178-1.177 1.904-2.801 1.904-4.596 0-3.59-2.91-6.5-6.5-6.5zm-8.5 6.5c0-4.694 3.806-8.5 8.5-8.5s8.5 3.806 8.5 8.5c0 1.986-.682 3.815-1.824 5.262l4.781 4.781-1.414 1.414-4.781-4.781c-1.447 1.142-3.276 1.824-5.262 1.824-4.694 0-8.5-3.806-8.5-8.5z"></path>';
  const PAUSE_ICON = '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"></path>';
  let searchIconMarkup = null;
  let feedIcon = null;
  let feedForm = null;

  // Permalink-based tweet numbering:
  // X virtualizes the timeline — only ~15 cellInnerDiv elements exist at once, recycled
  // as you scroll. We use each tweet's permalink (/user/status/ID) as a stable unique key.
  // As new tweets scroll into view, they get the next sequential number.
  // An ordered array tracks the sequence, and a Map provides O(1) lookup.
  // A MutationObserver re-stamps badges whenever the DOM recycles.
  let tweetOrder = [];            // permalinks in order of first appearance (scrolling down)
  let tweetNumberMap = new Map(); // permalink → assigned number
  let numberingObserver = null;

  // Feed items in the main column (excludes the sidebar's "Who to follow" cells)
  function getFeedItems() {
    const root = document.querySelector('[data-testid="primaryColumn"]') || document;
    return root.querySelectorAll(ITEM_SELECTOR);
  }

  // Extract a stable key: the post's permalink, or the person's profile link
  function getTweetPermalink(tweet) {
    if (tweet.getAttribute('data-testid') === 'UserCell') {
      const profileLink = tweet.querySelector('a[href^="/"]');
      return profileLink ? 'user:' + profileLink.getAttribute('href') : null;
    }
    // The main tweet's timestamp is an <a> with href containing /status/ and a <time> child.
    // Quoted tweets use a <div> for the date, so this selector is safe.
    const timeLink = tweet.querySelector('a[href*="/status/"] > time');
    if (!timeLink) return null;
    return timeLink.parentElement.getAttribute('href');
  }

  // Assign a number to a tweet if it hasn't been seen before
  function registerTweet(tweet) {
    const permalink = getTweetPermalink(tweet);
    if (!permalink) return null;
    if (!tweetNumberMap.has(permalink)) {
      const num = tweetOrder.length + 1;
      tweetOrder.push(permalink);
      tweetNumberMap.set(permalink, num);
    }
    return tweetNumberMap.get(permalink);
  }

  // Stamp (or update) the badge on a tweet's avatar column
  function stampTweetNumber(tweet, number) {
    const existing = tweet.querySelector('.xfeedsearch-tweet-number');
    if (existing) {
      if (existing.textContent == number) return;
      existing.textContent = number;
      return;
    }

    // Target the main tweet's avatar only (first one; quoted tweet avatars come later)
    // (UserAvatar-Container-* is the avatar in people lists)
    const allAvatars = tweet.querySelectorAll('[data-testid="Tweet-User-Avatar"], [data-testid^="UserAvatar-Container"]');
    if (allAvatars.length === 0) return;
    const mainAvatar = allAvatars[0];

    let avatarColumn = mainAvatar.closest('[class*="r-18kxxzh"][class*="r-1wron08"]');
    if (!avatarColumn) avatarColumn = mainAvatar;

    const badge = document.createElement('div');
    badge.className = 'xfeedsearch-tweet-number';
    badge.textContent = number;
    // Insert right after the avatar div (before the thread connector line)
    mainAvatar.insertAdjacentElement('afterend', badge);
  }

  // Register and stamp all currently visible tweets
  function numberVisibleTweets() {
    const tweets = getFeedItems();
    for (const tweet of tweets) {
      const num = registerTweet(tweet);
      if (num !== null) stampTweetNumber(tweet, num);
    }
  }

  // Start the always-on numbering observer
  function startNumberingObserver() {
    if (numberingObserver) return;
    const timeline = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    let rafPending = null;
    numberingObserver = new MutationObserver(() => {
      if (rafPending) return;
      rafPending = requestAnimationFrame(() => {
        rafPending = null;
        numberVisibleTweets();
      });
    });
    numberingObserver.observe(timeline, { childList: true, subtree: true });
    // Initial stamp
    numberVisibleTweets();
  }

  // Reset numbering (e.g. on SPA navigation to a different page)
  function resetNumbering() {
    tweetOrder = [];
    tweetNumberMap.clear();
    document.querySelectorAll('.xfeedsearch-tweet-number').forEach(el => el.remove());
  }

  // 0. Check if the current path is an allowed timeline and return it, or null
  function getBasePath(pathname) {
    pathname = pathname.replace(/\/+$/, '') || '/';
    if (ALLOWED_PATHS.includes(pathname)) return pathname;

    // Check prefix-based paths (e.g. /i/trending/123456)
    // Each sub-page (trend, bookmark folder) is its own timeline
    const prefixMatch = ALLOWED_PREFIXES.find(p => pathname === p || pathname.startsWith(p + '/'));
    if (prefixMatch) return pathname;

    // Profile pages (yours or anyone's): /handle and its timeline tabs.
    // Detected from the URL alone, so it works immediately after SPA navigation.
    const profile = pathname.match(PROFILE_PATH_RE);
    if (profile && !RESERVED_TOP_LEVEL_PATHS.has(profile[1].toLowerCase())) {
      return pathname.toLowerCase();
    }

    return null;
  }

  // 1. Insert a custom style rule for the custom height override
  function insertCustomHeightStyle() {
    const styleEl = document.createElement('style');
    styleEl.innerHTML = `
      .xfeedsearch-icon {
        cursor: pointer;
        pointer-events: auto;
        border-radius: 9999px;
        transition: color 0.15s, transform 0.15s;
      }
      .xfeedsearch-icon:hover {
        color: #1D9BF0;
        transform: scale(1.15);
      }
      form[aria-label="Search in feed"].xfeedsearch-searching {
        cursor: pointer;
      }
      form[aria-label="Search in feed"].xfeedsearch-searching .xfeedsearch-icon {
        color: #1D9BF0;
      }
      form[aria-label="Search in feed"].xfeedsearch-searching input {
        cursor: pointer;
      }
      .xfeedsearch-tweet-number {
        display: flex;
        justify-content: center;
        align-items: center;
        margin-top: 4px;
        font-size: 11px;
        font-weight: bold;
        color: #1D9BF0;
        background-color: rgba(29, 155, 240, 0.1);
        border-radius: 9999px;
        padding: 2px 6px;
        min-width: 24px;
        line-height: 1.2;
      }
    `;
    document.head.appendChild(styleEl);
  }

  // 2. Wait for the native search form to be present
  function waitForNativeSearch() {
    if (!getBasePath(location.pathname)) {
      console.log('[XFeedSearch] Current path not eligible. Skipping.');
      return;
    }
    // Use the sidebar search; some pages (e.g. bookmarks) have their own search form in the main column
    const nativeSearchForm = document.querySelector('[data-testid="sidebarColumn"] form[aria-label="Search"]') ||
      [...document.querySelectorAll('form[aria-label="Search"]')].find(f => !f.closest('[data-testid="primaryColumn"]'));
    if (nativeSearchForm) {
      insertCustomHeightStyle();
      setTimeout(() => {
        console.log('[XFeedSearch v2] Native search form found. Inserting Search in feed.');
        insertSearchInFeed(nativeSearchForm);
        numberingBasePath = getBasePath(location.pathname);
        startNumberingObserver();
      }, 500);
    } else {
      setTimeout(waitForNativeSearch, SEARCH_INTERVAL_MS);
    }
  }

  // 3. Clone the native search form, modify it, and insert it below the native search form
  function insertSearchInFeed(nativeSearchForm) {
    if (document.querySelector('form[aria-label="Search in feed"]')) {
      console.log('[XFeedSearch v2] Search in feed form already exists.');
      return;
    }

    const clonedForm = nativeSearchForm.cloneNode(true);
    clonedForm.setAttribute('aria-label', 'Search in feed');

    const clonedInput = clonedForm.querySelector('input[aria-label="Search query"]') ||
                        clonedForm.querySelector('input[type="text"], input[type="search"], input:not([type])');
    if (clonedInput) {
      clonedInput.setAttribute('aria-label', 'Search in feed query');
      clonedInput.setAttribute('placeholder', 'Search in feed');
      clonedInput.value = paused ? searchQuery : ''; // keep a paused query if the bar is rebuilt
    }

    // Drop any cloned buttons (e.g. X's "clear" button): the magnifier icon is our control.
    clonedForm.querySelectorAll('button').forEach(b => b.remove());

    // The magnifier icon becomes the Search / Pause / Resume control.
    let icon = clonedForm.querySelector('svg');
    if (!icon) {
      icon = document.createElementNS(SVG_NS, 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.style.width = '18px';
      icon.style.height = '18px';
      icon.style.fill = 'currentColor';
      clonedForm.insertAdjacentElement('afterbegin', icon);
    }
    icon.classList.add('xfeedsearch-icon');
    icon.setAttribute('role', 'button');
    icon.setAttribute('aria-label', 'Search in feed');
    if (!searchIconMarkup) searchIconMarkup = icon.innerHTML || FALLBACK_SEARCH_ICON;
    feedIcon = icon;
    feedForm = clonedForm;
    updateControlState();

    removeProblematicClassesRecursively(clonedForm, ['xcajam', '1867qdf']);
    clonedForm.style.position = 'static';

    const wrapper = document.createElement('div');
    wrapper.className = 'xfeedsearch-wrapper';
    wrapper.style.position = 'static';
    wrapper.style.marginTop = '8px';
    wrapper.appendChild(clonedForm);
    nativeSearchForm.insertAdjacentElement('afterend', wrapper);
    console.log('[XFeedSearch v2] Cloned Search in feed form inserted.');

    // 4. Find the five-level ancestor of the inserted form and expand its height
    // to accommodate the extra search bar. We read the current height and add the
    // height of the cloned form + margin. Same for the next sibling (spacer element).
    const searchFeedForm = document.querySelector('form[aria-label="Search in feed"]');
    if (searchFeedForm) {
      let ancestor = searchFeedForm;
      for (let i = 0; i < 5; i++) {
        if (ancestor.parentElement) {
          ancestor = ancestor.parentElement;
        }
      }

      const extraHeight = (wrapper.offsetHeight || 52) + (parseFloat(wrapper.style.marginTop) || 0);

      const expandElement = (el) => {
        const current = el.getBoundingClientRect().height ||
                        parseFloat(getComputedStyle(el).height) || 0;
        el.style.setProperty('height', (current + extraHeight) + 'px', 'important');
        el.style.setProperty('min-height', (current + extraHeight) + 'px', 'important');
      };

      expandElement(ancestor);
      console.log('[XFeedSearch v2] Expanded ancestor height by ' + extraHeight + 'px:', ancestor);

      if (ancestor.nextElementSibling) {
        expandElement(ancestor.nextElementSibling);
        console.log('[XFeedSearch v2] Expanded sibling height by ' + extraHeight + 'px:', ancestor.nextElementSibling);
      }
    } else {
      console.error('[XFeedSearch v2] Could not find inserted Search in feed form for height override.');
    }

    // 5. Add event listeners.
    // - Enter in the input starts/resumes the search, or pauses it while searching.
    // - Clicking the magnifier starts/resumes the search.
    // - While searching, clicking anywhere on the search bar pauses it.
    clonedForm.addEventListener('submit', e => e.preventDefault());
    // Capture phase on the form so nothing inside it can swallow the key first.
    clonedForm.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      // Ignore the Enter that confirms IME (e.g. Japanese) input.
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      handleSearch(clonedInput); // starts/resumes when idle or paused, pauses while searching
    }, true);
    clonedForm.addEventListener('click', e => {
      if (timerID) {
        e.preventDefault();
        e.stopPropagation();
        handleSearch(clonedInput);
        if (clonedInput) clonedInput.focus();
      } else if (icon.contains(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        handleSearch(clonedInput);
      }
    }, true);
  }

  // Icon for each state: magnifier when idle/paused, pause bars while searching.
  function updateControlState() {
    if (!feedIcon || !feedForm) return;
    const searching = !!timerID;
    feedForm.classList.toggle('xfeedsearch-searching', searching);
    feedIcon.innerHTML = searching ? PAUSE_ICON : searchIconMarkup;
    const label = searching ? 'Pause search (click anywhere on the bar)'
                : paused ? 'Resume search'
                : 'Search in feed';
    feedIcon.setAttribute('aria-label', label);
    let title = feedIcon.querySelector('title');
    if (!title) {
      title = document.createElementNS(SVG_NS, 'title');
      feedIcon.prepend(title);
    }
    title.textContent = label;
  }

  // 6. Recursively remove classes that impose fixed/absolute positioning.
  function removeProblematicClassesRecursively(elem, badFragments) {
    if (elem.classList) {
      const newClasses = [...elem.classList].filter(
        cls => !badFragments.some(fragment => cls.includes(fragment))
      );
      elem.className = newClasses.join(' ');
    }
    if (elem.style && (elem.style.position === 'fixed' || elem.style.position === 'absolute')) {
      elem.style.position = 'static';
    }
    for (const child of elem.children) {
      removeProblematicClassesRecursively(child, badFragments);
    }
  }

  // 7. Toggle search logic (start, pause, resume).
  function handleSearch(input) {
    if (timerID) {
      clearInterval(timerID);
      timerID = null;
      paused = true;
    } else {
      const query = input ? input.value.trim() : '';
      if (!query) {
        if (input) input.focus();
        return;
      }
      searchQuery = query;
      paused = false;
      startSearching();
    }
    updateControlState();
  }

  // Stop an active search without losing it (e.g. on navigation): it stays paused,
  // so Enter / the icon resumes it once back on a timeline.
  function interruptSearch() {
    if (!timerID) return;
    clearInterval(timerID);
    timerID = null;
    paused = true;
    resumeFromElement = null;
    updateControlState();
    console.log('[XFeedSearch v2] Search paused due to navigation.');
  }

  // 8. Start periodic tweet searching.
  function startSearching() {
    if (timerID) clearInterval(timerID);
    resumeFromElement = getFocusedTweet() || null;
    timerID = setInterval(() => {
      if (!paused) performSearch();
    }, SEARCH_INTERVAL_MS);
  }

  function getFocusedTweet() {
    const tweets = getFeedItems();
    const viewportMid = window.innerHeight / 2;
    let candidate = null;
    tweets.forEach(tweet => {
      const rect = tweet.getBoundingClientRect();
      if (rect.top <= viewportMid && rect.bottom >= viewportMid) {
        candidate = tweet;
      }
    });
    return candidate;
  }

  // 9. Perform the tweet search.
  function performSearch() {
    const tweets = getFeedItems();
    let found = false;
    let startProcessing = !resumeFromElement;

    for (const tweet of tweets) {
      if (!startProcessing) {
        if (resumeFromElement && tweet.isSameNode(resumeFromElement)) {
          startProcessing = true;
        }
        continue;
      }

      const textContent = tweet.innerText || '';
      if (foldForSearch(textContent).includes(foldForSearch(searchQuery))) {
        tweet.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => {
          highlightTweet(tweet, searchQuery);
        }, 150);

        clearInterval(timerID);
        timerID = null;
        found = true;
        paused = false;
        updateControlState();
        break;
      }
    }

    if (!found) {
      window.scrollBy(0, window.innerHeight * 2);
      setTimeout(() => {
        resumeFromElement = getFocusedTweet();
      }, 100);
    }
  }

  // Accent-, case- and width-insensitive matching: "José" / "JOSE" / "Ｊｏｓｅ" all match "jose".
  // NFKD splits accented letters into base + combining mark; only Latin-style combining
  // marks (U+0300–U+036F) are dropped, so e.g. Japanese dakuten (が ≠ か) are kept.
  function foldChar(ch) {
    return ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function foldForSearch(str) {
    let out = '';
    for (const ch of str) out += foldChar(ch);
    return out;
  }

  // Find a folded needle in the original text; returns [start, end] offsets in the original string.
  function findFoldedRange(text, needle) {
    if (!needle) return null;
    let folded = '';
    const map = []; // folded index → original index
    let i = 0;
    for (const ch of text) {
      const f = foldChar(ch);
      for (let k = 0; k < f.length; k++) map.push(i);
      folded += f;
      i += ch.length;
    }
    map.push(text.length);
    const idx = folded.indexOf(needle);
    if (idx === -1) return null;
    const start = map[idx];
    const last = map[idx + needle.length - 1];
    let end = map[idx + needle.length];
    // Match ended inside a character that folds to several (e.g. "ﬁ" → "fi"): include it whole
    if (end <= last) end = last + (text.codePointAt(last) > 0xffff ? 2 : 1);
    return [start, end];
  }

  // Wrap the first visible-text occurrence of the query in <mark>.
  // Works on text nodes only, so attributes (e.g. href="/handle") are never touched
  // and X's own DOM/event handlers stay intact.
  function highlightTweet(tweet, query) {
    const needle = foldForSearch(query);
    const walker = document.createTreeWalker(tweet, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = findFoldedRange(node.nodeValue, needle);
      if (!range) continue;
      const domRange = document.createRange();
      domRange.setStart(node, range[0]);
      domRange.setEnd(node, range[1]);
      domRange.surroundContents(document.createElement('mark'));
      return;
    }
    // The match spans several elements (e.g. "@" and the handle rendered separately):
    // outline the whole item instead.
    tweet.style.outline = '2px solid #1D9BF0';
    tweet.style.borderRadius = '8px';
    setTimeout(() => { tweet.style.outline = ''; }, 3000);
  }

  // 10. Monitor URL changes due to SPA navigation and re-run insertion logic.
  // Track which timeline the numbering belongs to, so clicking into a tweet
  // and pressing back preserves the numbers.
  let numberingBasePath = null; // the allowed path where current numbering started

  function observeUrlAndDomChanges() {
    let lastUrl = location.href;
    const observer = new MutationObserver(() => {
      const currentUrl = location.href;
      if (currentUrl !== lastUrl) {
        lastUrl = currentUrl;
        console.log('[XFeedSearch v2] URL changed via SPA navigation.');
        interruptSearch();
        if (debounceTimeout) clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(() => {
          const currentBasePath = getBasePath(location.pathname);

          if (currentBasePath && currentBasePath !== numberingBasePath) {
            // Navigated to a different timeline — reset numbering
            resetNumbering();
            numberingBasePath = currentBasePath;
            if (numberingObserver) {
              numberingObserver.disconnect();
              numberingObserver = null;
            }
          } else if (currentBasePath && currentBasePath === numberingBasePath) {
            // Returned to the same timeline (e.g. back from a tweet detail) — keep numbering,
            // just restart the observer if needed
            if (!numberingObserver) {
              // Small delay to let the DOM settle before re-observing
              setTimeout(() => startNumberingObserver(), 300);
            }
          } else {
            // Navigated to a non-allowed page (e.g. tweet detail) — stop observer
            // but keep the numbering data so it's there when we come back
            if (numberingObserver) {
              numberingObserver.disconnect();
              numberingObserver = null;
            }
          }

          waitForNativeSearch();
        }, 300);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener('load', () => {
    setTimeout(() => {
      // Only resume search if the "Search in feed" input is focused.
      const searchInput = document.querySelector('form[aria-label="Search in feed"] input[aria-label="Search in feed query"]');
      if (searchInput && document.activeElement === searchInput) {
        if (searchQuery && !timerID && !paused) {
          startSearching();
          updateControlState();
        }
      }
    }, RELOAD_TIMEOUT_MS);
  });

  waitForNativeSearch();
  observeUrlAndDomChanges();
})();
