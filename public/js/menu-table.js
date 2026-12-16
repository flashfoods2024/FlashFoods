(function() {
  // Vendor/import tables use the in-toolbar #import-search input.
  // The shop details page has no toolbar: its Canteens-style pill search bar
  // carries [data-menu-search] and is the one authoritative query input.
  var searchEl = document.getElementById('import-search') || document.querySelector('[data-menu-search]');
  var clearEl = document.querySelector('[data-search-clear]');
  var emptyEl = document.getElementById('menu-empty');
  var filterBtns = document.querySelectorAll('.filter-btn');
  var catFilter = document.getElementById('cat-filter');
  var sortToggle = document.getElementById('menu-sort-toggle');
  var sortWrap = document.getElementById('menu-sort-wrap');
  var sortSelect = document.getElementById('menu-sort');

  function getActiveSort() {
    try {
      return new URLSearchParams(window.location.search).get('sort') || '';
    } catch (e) {
      return '';
    }
  }

  function isCustomSortActive() {
    var sort = getActiveSort();
    return sort === 'price_asc' || sort === 'price_desc' || sort === 'bestsellers';
  }

  // Show the persisted sort when landing on a sorted URL so the selection
  // is visible without requiring a second tap on the toggle.
  if (sortWrap && sortSelect && isCustomSortActive()) {
    sortWrap.hidden = false;
    if (sortToggle) sortToggle.setAttribute('aria-expanded', 'true');
  }

  window.__menuTable = {
    searchEl: searchEl,
    filterBtns: filterBtns,
    catFilter: catFilter,
    reviewMode: false
  };

  function getActiveFilter() {
    var btn = document.querySelector('.filter-btn.is-active');
    return btn ? btn.getAttribute('data-filter') : 'all';
  }

  function getSelectedCategory() {
    return catFilter ? catFilter.value : '';
  }

  window.__menuTable.applyFilters = function() {
    var q = searchEl ? searchEl.value.toLowerCase().trim() : '';
    var filter = getActiveFilter();
    var selectedCat = getSelectedCategory();
    var rows = document.querySelectorAll('#import-table tbody tr');
    var rMode = window.__menuTable.reviewMode;

    rows.forEach(function(row) {
      if (row.classList.contains('row--deleted')) return;
      var show = true;

      if (q) {
        // Match item name and category (server-rendered lowercase attributes),
        // not row textContent — that would also match "Available"/"Add to Cart".
        var haystack = ((row.getAttribute('data-name') || '') + ' ' +
          (row.getAttribute('data-category') || '')).toLowerCase();
        if (haystack.indexOf(q) === -1) show = false;
      }

      if (show && filter !== 'all') {
        var status = row.getAttribute('data-status');
        var ft = row.getAttribute('data-foodtype');
        var conf = parseFloat(row.getAttribute('data-confidence'));
        if (filter === 'ready')         { if (status !== 'ready') show = false; }
        else if (filter === 'review')   { if (status !== 'review') show = false; }
        else if (filter === 'duplicate'){ if (status !== 'duplicate') show = false; }
        else if (filter === 'noprice')  { if (status !== 'noprice') show = false; }
        else if (filter === 'lowconf')  { if (conf >= 0.7) show = false; }
        else if (filter === 'veg' || filter === 'non-veg' || filter === 'egg' || filter === 'both') {
          // Exact match: "both" is its own classification and is never folded
          // into Veg or Non-Veg results.
          if (ft !== filter) show = false;
        }
      }

      if (show && selectedCat) {
        var rowCat = row.getAttribute('data-category');
        if (rowCat !== selectedCat.toLowerCase()) show = false;
      }

      if (show && rMode && filter !== 'ready') {
        if (row.getAttribute('data-status') === 'ready') show = false;
      }

      row.classList.toggle('is-hidden', !show);
    });

    // ── REVIEW ISSUES dedup (client-side only) ──
    // Runs in Review Issues mode (rMode on, not on the Ready tab) and on
    // the Duplicates filter tab. Collapses identity-key groups so each
    // duplicated dish shows once:
    // the first visible member stays, later members are hidden and
    // unchecked (unchecked keeps them out of further batch/discard
    // selection while hidden). DOM order untouched, no rows removed,
    // nothing marked deleted — switching tabs restores every row.
    if ((rMode && filter !== 'ready') || filter === 'duplicate') {
      var seenKeys = {};
      rows.forEach(function(row, ri) {
        if (row.classList.contains('row--deleted')) return;
        if (row.classList.contains('is-hidden')) return;
        var nameInput = row.querySelector('input[name$="[name]"]');
        var identityKey = String((nameInput && nameInput.value) || '').toLowerCase().trim();
        if (!identityKey) identityKey = 'row-' + row.getAttribute('data-index') + '-' + ri;
        if (seenKeys[identityKey]) {
          row.classList.add('is-hidden');
          var cb = row.querySelector('.row-select');
          if (cb) cb.checked = false;
        } else {
          seenKeys[identityKey] = true;
        }
      });
    }

    if (emptyEl) {
      var visible = 0;
      rows.forEach(function(row) {
        if (row.classList.contains('row--deleted')) return;
        if (!row.classList.contains('is-hidden')) visible++;
      });
      emptyEl.hidden = visible > 0;
    }

    if (clearEl) clearEl.hidden = !searchEl || !searchEl.value;
  };

  // Stable availability grouping for live menu updates. The secondary key is
  // the pre-partition `data-menu-order`, not `data-index` (which is assigned
  // after the first availability sort) or the current DOM position. A row that
  // flips unavailable and back therefore returns to its original alphabetical
  // place instead of drifting. Re-appending existing <tr> nodes cannot
  // duplicate or drop a row. Vendor/import tables have no [data-available]
  // rows, so they are left exactly as they are.
  window.__menuTable.sortByAvailability = function() {
    // A server sort owns the row order; live availability updates must only
    // repaint badges/actions, never re-sort, or price/bestseller order is lost.
    if (isCustomSortActive()) return;
    var tbody = document.querySelector('#import-table tbody');
    if (!tbody) return;
    var rows = Array.prototype.slice.call(tbody.querySelectorAll('tr'));
    var hasAvailabilityRows = rows.some(function(row) {
      return row.hasAttribute('data-available');
    });
    if (!hasAvailabilityRows) return;

    function menuOrder(row) {
      var order = parseInt(row.getAttribute('data-menu-order'), 10);
      if (!isNaN(order)) return order;
      var index = parseInt(row.getAttribute('data-index'), 10);
      return isNaN(index) ? 0 : index;
    }

    function menuOrder(row) {
      var order = parseInt(row.getAttribute('data-menu-order'), 10);
      if (!isNaN(order)) return order;
      var index = parseInt(row.getAttribute('data-index'), 10);
      return isNaN(index) ? 0 : index;
    }

    function monthlyRank(row) {
      var rank = parseInt(row.getAttribute('data-monthly-rank'), 10);
      return isNaN(rank) ? menuOrder(row) : rank;
    }

    function rowTier(row) {
      var attr = parseInt(row.getAttribute("data-availability-tier"), 10);
      var available = row.getAttribute("data-available") !== "false";
      if (available) return attr === 1 ? 1 : 0;
      if (!isNaN(attr) && attr === 1) return 1;
      return 2;
    }

    var tiers = [[], [], []];
    rows.forEach(function(row) {
      tiers[rowTier(row)].push(row);
    });
    tiers[0].sort(function(a, b) {
      return monthlyRank(a) - monthlyRank(b) || menuOrder(a) - menuOrder(b);
    });
    tiers[1].sort(function(a, b) {
      return menuOrder(a) - menuOrder(b);
    });
    tiers[2].sort(function(a, b) {
      return menuOrder(a) - menuOrder(b);
    });
    tiers[0].concat(tiers[1], tiers[2]).forEach(function(row) {
      tbody.appendChild(row);
    });
  };

  var applyFilters = window.__menuTable.applyFilters;

  if (searchEl) {
    searchEl.addEventListener('input', applyFilters);
  }

  if (clearEl && searchEl) {
    clearEl.addEventListener('click', function() {
      searchEl.value = '';
      applyFilters();
      searchEl.focus();
    });
  }

  filterBtns.forEach(function(btn) {
    btn.addEventListener('click', function() {
      filterBtns.forEach(function(b) { b.classList.remove('is-active'); });
      btn.classList.add('is-active');
      window.__menuTable.reviewMode = false;
      applyFilters();
    });
  });

  if (catFilter) {
    catFilter.addEventListener('change', applyFilters);
  }

  if (sortToggle && sortWrap) {
    sortToggle.addEventListener('click', function() {
      sortWrap.hidden = !sortWrap.hidden;
      sortToggle.setAttribute('aria-expanded', sortWrap.hidden ? 'false' : 'true');
      if (!sortWrap.hidden && sortSelect) sortSelect.focus();
    });
  }

  if (sortSelect) {
    sortSelect.addEventListener('change', function() {
      var value = sortSelect.value;
      var url = new URL(window.location.href);
      if (value) url.searchParams.set('sort', value);
      else url.searchParams.delete('sort');
      window.location.href = url.pathname + (url.searchParams.toString() ? '?' + url.searchParams.toString() : '');
    });
  }

  document.addEventListener('keydown', function(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      if (searchEl) searchEl.focus();
    }
  });
})();
