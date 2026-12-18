(function () {
  var container = document.querySelector("[data-category-timings-container]");
  if (!container) return;

  var template = container.querySelector("[data-timing-template]");
  var addBtn = document.getElementById("add-timing-btn");
  var countHint = document.getElementById("timing-count-hint");
  var maxRows = parseInt(container.getAttribute("data-max-timings") || "20", 10);
  var shopCategories = [];

  try {
    shopCategories = JSON.parse(container.getAttribute("data-shop-categories") || "[]");
  } catch (e) {
    shopCategories = [];
  }

  function getRows() {
    return container.querySelectorAll(".timing-row:not([data-timing-template])");
  }

  function updateRowNames(row, index) {
    var selects = row.querySelectorAll("select, input");
    selects.forEach(function (el) {
      var name = el.getAttribute("name") || el.getAttribute("data-name-template");
      if (name) {
        el.setAttribute(
          "name",
          name.replace(/__INDEX__/g, String(index)).replace(/\[\d+\]/, "[" + index + "]"),
        );
      }
      el.disabled = false;
    });
    row.setAttribute("data-timing-index", String(index));
  }

  function updateAddButtonState() {
    var rowCount = getRows().length;
    if (addBtn) {
      addBtn.disabled = rowCount >= maxRows;
    }
    if (countHint) {
      countHint.hidden = rowCount < maxRows;
    }
  }

  function populateSelect(select, selectedValue) {
    var currentValue = select.value;
    var categoriesToUse = shopCategories.length > 0 ? shopCategories : (select.dataset.fallbackCategories ? JSON.parse(select.dataset.fallbackCategories) : []);

    if (categoriesToUse.length === 0 && select.options.length > 1) {
      categoriesToUse = Array.from(select.options).slice(1).map(function (opt) { return opt.value; });
    }

    if (categoriesToUse.length > 0 && select.options.length <= 1) {
      categoriesToUse.forEach(function (cat) {
        var opt = document.createElement("option");
        opt.value = cat;
        opt.textContent = cat;
        select.appendChild(opt);
      });
    }

    if (selectedValue) {
      select.value = selectedValue;
    } else if (currentValue) {
      select.value = currentValue;
    }
  }

  function addRow() {
    if (!template) return;
    var rowCount = getRows().length;
    if (rowCount >= maxRows) return;

    var clone = template.cloneNode(true);
    clone.hidden = false;
    clone.removeAttribute("data-timing-template");

    var newIndex = rowCount;
    updateRowNames(clone, newIndex);

    var selects = clone.querySelectorAll("select.timing-category-select");
    selects.forEach(function (sel) { populateSelect(sel, ""); });

    container.insertBefore(clone, template);
    updateAddButtonState();
  }

  function removeRow(button) {
    var row = button.closest(".timing-row");
    if (!row) return;

    var rowCount = getRows().length;

    if (rowCount <= 1) {
      var selects = row.querySelectorAll("select");
      var inputs = row.querySelectorAll("input[type='time']");
      selects.forEach(function (sel) { sel.value = ""; });
      inputs.forEach(function (inp) { inp.value = ""; });
      var removeInput = row.querySelector("input[name$='[remove]']");
      if (removeInput) removeInput.value = "";
      return;
    }

    var index = parseInt(row.getAttribute("data-timing-index") || "-1", 10);
    if (index >= 0) {
      var removeInput = document.createElement("input");
      removeInput.type = "hidden";
      removeInput.name = "timings[" + index + "][remove]";
      removeInput.value = "true";
      container.appendChild(removeInput);
    }

    row.remove();
    reindexRows();
    updateAddButtonState();
  }

  function reindexRows() {
    var rows = getRows();
    rows.forEach(function (row, i) {
      updateRowNames(row, i);
    });
  }

  container.addEventListener("click", function (event) {
    var removeBtn = event.target.closest(".btn-remove");
    if (removeBtn && !removeBtn.closest("[data-timing-template]")) {
      removeRow(removeBtn);
    }
  });

  if (addBtn) {
    addBtn.addEventListener("click", addRow);
  }

  var initialRows = getRows();
  initialRows.forEach(function (row, i) {
    var select = row.querySelector("select.timing-category-select");
    if (select) {
      var selectedVal = select.getAttribute("data-selected") || select.value;
      populateSelect(select, selectedVal);
    }
  });

  updateAddButtonState();
})();