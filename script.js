/* Paperly PDF Editor */
(() => {
  "use strict";

  if (!window.pdfjsLib || !window.PDFLib) {
    alert("PDF libraries did not load. Check your internet connection.");
    return;
  }

  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  const $ = id => document.getElementById(id);
  const input = $("pdfInput");
  const canvas = $("pdfCanvas");
  const ctx = canvas.getContext("2d");
  const stage = $("pdfStage");
  const textLayer = $("textLayer");
  const overlay = $("overlayLayer");

  let pdf = null;
  let originalBytes = null;
  let pageNumber = 1;
  let viewport = null;
  let zoom = 1;
  let tool = "select";
  let added = [];
  let covers = [];
  let removedPages = new Set();
  let rotations = {};
  let selectedItem = null;
  let selectedText = "";
  let selectedRects = [];
  let dragging = null;
  let coverStart = null;
  let coverPreview = null;
  let bold = false;
  let italic = false;
  let exporting = false;

  const status = message => {
    $("statusText").textContent = message;
  };

  function clearSelection() {
    selectedText = "";
    selectedRects = [];
    window.getSelection()?.removeAllRanges();
  }

  function formatting() {
    return {
      fontSize: Math.max(6, Math.min(120, Number($("fontSize").value) || 18)),
      fontFamily: $("fontFamily").value,
      color: $("textColor").value,
      bold,
      italic
    };
  }

  // Theme
  $("themeBtn").onclick = () => {
    document.body.classList.toggle("dark-theme");
    const dark = document.body.classList.contains("dark-theme");
    $("themeBtn").textContent = dark ? "☀️ Light Mode" : "🌙 Dark Mode";
    try {
      localStorage.setItem("paperly-theme", dark ? "dark" : "light");
    } catch (_) {}
  };

  try {
    if (localStorage.getItem("paperly-theme") === "dark") {
      document.body.classList.add("dark-theme");
      $("themeBtn").textContent = "☀️ Light Mode";
    }
  } catch (_) {}

  // Open PDF
  $("uploadBtn").onclick = () => input.click();
  $("emptyUploadBtn").onclick = () => input.click();

  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;

    try {
      status("Opening PDF...");
      originalBytes = await file.arrayBuffer();
      pdf = await pdfjsLib.getDocument({
        data: new Uint8Array(originalBytes.slice(0))
      }).promise;

      pageNumber = 1;
      added = [];
      covers = [];
      removedPages = new Set();
      rotations = {};
      selectedItem = null;
      clearSelection();

      $("documentName").textContent = file.name;
      $("emptyState").hidden = true;
      $("editorArea").hidden = false;
      $("downloadBtn").disabled = false;

      await renderPage();
      status("PDF opened successfully");
    } catch (error) {
      console.error(error);
      alert("Could not open this PDF. Check that it is valid and not password-protected.");
      status("PDF loading failed");
    }
  };

  // Render page
  async function renderPage() {
    if (!pdf) return;

    const page = await pdf.getPage(pageNumber);
    const rotation = rotations[pageNumber] || 0;
    const base = page.getViewport({ scale: 1, rotation });
    const available = Math.max(280, $("editorArea").clientWidth - 32);

    zoom = Math.min(1.5, available / base.width);
    viewport = page.getViewport({ scale: zoom, rotation });

    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * pixelRatio);
    canvas.height = Math.floor(viewport.height * pixelRatio);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    stage.style.width = `${viewport.width}px`;
    stage.style.height = `${viewport.height}px`;

    textLayer.style.width = `${viewport.width}px`;
    textLayer.style.height = `${viewport.height}px`;
    overlay.style.width = `${viewport.width}px`;
    overlay.style.height = `${viewport.height}px`;

    textLayer.replaceChildren();
    overlay.replaceChildren();

    await page.render({
      canvasContext: ctx,
      viewport,
      transform: pixelRatio === 1
        ? null
        : [pixelRatio, 0, 0, pixelRatio, 0, 0]
    }).promise;

    await buildTextLayer(page);
    drawOverlays();

    $("pageInfo").textContent = `Page ${pageNumber} / ${pdf.numPages}`;
    $("prevPageBtn").disabled = pageNumber <= 1;
    $("nextPageBtn").disabled = pageNumber >= pdf.numPages;
  }

  // Original PDF text layer
  async function buildTextLayer(page) {
    const content = await page.getTextContent();
    const fragment = document.createDocumentFragment();

    for (const item of content.items) {
      if (!item.str) continue;

      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const height = Math.hypot(tx[2], tx[3]);
      const angle = Math.atan2(tx[1], tx[0]);
      const span = document.createElement("span");

      span.textContent = item.str;
      span.style.position = "absolute";
      span.style.left = `${tx[4]}px`;
      span.style.top = `${tx[5] - height}px`;
      span.style.fontSize = `${height}px`;
      span.style.fontFamily = "sans-serif";
      span.style.color = "transparent";
      span.style.whiteSpace = "pre";
      span.style.transformOrigin = "0 0";

      if (angle) span.style.transform = `rotate(${angle}rad)`;
      fragment.appendChild(span);
    }

    textLayer.appendChild(fragment);
  }

  // Capture original text selection
  document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    if (!textLayer.contains(selection.anchorNode) ||
        !textLayer.contains(selection.focusNode)) return;

    selectedText = selection.toString();
    const stageRect = stage.getBoundingClientRect();

    selectedRects = Array.from(selection.getRangeAt(0).getClientRects())
      .filter(rect => rect.width > 0 && rect.height > 0)
      .map(rect => {
        // Expand the selection slightly so anti-aliased edges and tiny
        // remnants (such as dots or parts of letters) are fully covered.
        const padding = 4;
        const x = rect.left - stageRect.left;
        const y = rect.top - stageRect.top;
        const left = Math.max(0, x - padding);
        const top = Math.max(0, y - padding);
        const right = Math.min(viewport.width, x + rect.width + padding);
        const bottom = Math.min(viewport.height, y + rect.height + padding);

        return {
          page: pageNumber,
          x: left,
          y: top,
          width: Math.max(0, right - left),
          height: Math.max(0, bottom - top)
        };
      });

    status("Original PDF text selected");
  });

  // Tool buttons
  function setTool(name, buttonId) {
    tool = name;
    document.querySelectorAll(".tool").forEach(button =>
      button.classList.remove("active")
    );
    $(buttonId).classList.add("active");
    stage.style.cursor = name === "add" ? "text" :
      name === "cover" ? "crosshair" :
      name === "move" ? "move" : "text";
    status(`Tool: ${name}`);
  }

  $("selectTool").onclick = () => setTool("select", "selectTool");
  $("addTextTool").onclick = () => setTool("add", "addTextTool");
  $("moveTextTool").onclick = () => setTool("move", "moveTextTool");
  $("coverTool").onclick = () => setTool("cover", "coverTool");

  $("boldBtn").onclick = () => {
    bold = !bold;
    $("boldBtn").classList.toggle("active", bold);
  };

  $("italicBtn").onclick = () => {
    italic = !italic;
    $("italicBtn").classList.toggle("active", italic);
  };

  $("applyStyleBtn").onclick = () => {
    if (!selectedItem) {
      alert("Select an added or moved text item first.");
      return;
    }
    Object.assign(selectedItem, formatting());
    drawOverlays();
  };

  function position(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  // Add text
  stage.addEventListener("click", event => {
    if (!pdf || tool !== "add" || event.target.closest(".added-text")) return;

    const point = position(event);
    const value = prompt("Enter text to add:");
    if (value === null || !value.trim()) return;

    const item = {
      id: Date.now() + Math.random(),
      page: pageNumber,
      x: point.x,
      y: point.y,
      text: value,
      ...formatting()
    };

    added.push(item);
    selectedItem = item;
    drawOverlays();
    setTool("select", "selectTool");
  });

  // Draw overlays
  function drawOverlays() {
    overlay.replaceChildren();

    for (const cover of covers.filter(item => item.page === pageNumber)) {
      const element = document.createElement("div");
      element.className = "cover-box";
      Object.assign(element.style, {
        left: `${cover.x}px`,
        top: `${cover.y}px`,
        width: `${cover.width}px`,
        height: `${cover.height}px`
      });
      overlay.appendChild(element);
    }

    for (const item of added.filter(item => item.page === pageNumber)) {
      const element = document.createElement("div");
      element.className = "added-text" +
        (selectedItem === item ? " selected" : "");
      element.textContent = item.text;

      Object.assign(element.style, {
        left: `${item.x}px`,
        top: `${item.y}px`,
        fontSize: `${item.fontSize}px`,
        fontFamily: item.fontFamily,
        color: item.color,
        fontWeight: item.bold ? "bold" : "normal",
        fontStyle: item.italic ? "italic" : "normal"
      });

      element.onpointerdown = event => {
        if (tool !== "select" && tool !== "move") return;
        event.stopPropagation();
        selectedItem = item;
        dragging = {
          item,
          startX: event.clientX,
          startY: event.clientY,
          x: item.x,
          y: item.y
        };
        drawOverlays();
      };

      overlay.appendChild(element);
    }
  }

  // Move added or replacement text
  window.addEventListener("pointermove", event => {
    if (!dragging) return;

    dragging.item.x = Math.max(0, Math.min(
      viewport.width,
      dragging.x + event.clientX - dragging.startX
    ));
    dragging.item.y = Math.max(0, Math.min(
      viewport.height,
      dragging.y + event.clientY - dragging.startY
    ));
    drawOverlays();
  });

  window.addEventListener("pointerup", () => {
    dragging = null;
  });

  // Draw cover rectangle
  stage.addEventListener("pointerdown", event => {
    if (tool !== "cover") return;

    coverStart = position(event);
    coverPreview = document.createElement("div");
    coverPreview.className = "cover-box";

    Object.assign(coverPreview.style, {
      left: `${coverStart.x}px`,
      top: `${coverStart.y}px`,
      width: "0px",
      height: "0px"
    });

    overlay.appendChild(coverPreview);
    stage.setPointerCapture(event.pointerId);
  });

  stage.addEventListener("pointermove", event => {
    if (!coverStart || !coverPreview) return;

    const point = position(event);
    Object.assign(coverPreview.style, {
      left: `${Math.min(point.x, coverStart.x)}px`,
      top: `${Math.min(point.y, coverStart.y)}px`,
      width: `${Math.abs(point.x - coverStart.x)}px`,
      height: `${Math.abs(point.y - coverStart.y)}px`
    });
  });

  stage.addEventListener("pointerup", () => {
    if (!coverStart || !coverPreview) return;

    const box = {
      page: pageNumber,
      x: parseFloat(coverPreview.style.left),
      y: parseFloat(coverPreview.style.top),
      width: parseFloat(coverPreview.style.width),
      height: parseFloat(coverPreview.style.height)
    };

    if (box.width > 3 && box.height > 3) covers.push(box);
    coverStart = null;
    coverPreview = null;
    drawOverlays();
  });

  // Delete original selected text visually or added text
  $("deleteTextBtn").onclick = () => {
    if (selectedRects.length) {
      covers.push(...selectedRects);
      clearSelection();
      drawOverlays();
      status("Selected original text covered");
      return;
    }

    if (selectedItem) {
      added = added.filter(item => item !== selectedItem);
      selectedItem = null;
      drawOverlays();
      status("Added text deleted");
      return;
    }

    alert("Select original or added text first.");
  };

  // Move original selected text as a replacement overlay
  $("moveSelectionBtn").onclick = () => {
    if (!selectedText || !selectedRects.length) {
      alert("Select a word, line or paragraph first.");
      return;
    }

    const rects = selectedRects.map(rect => ({ ...rect }));
    const x = Math.min(...rects.map(rect => rect.x));
    const y = Math.min(...rects.map(rect => rect.y));

    covers.push(...rects);

    const item = {
      id: Date.now() + Math.random(),
      page: pageNumber,
      x,
      y,
      text: selectedText,
      ...formatting()
    };

    added.push(item);
    selectedItem = item;
    clearSelection();
    drawOverlays();
    setTool("move", "moveTextTool");
  };

  // Copy selected text
  $("copyTextBtn").onclick = async () => {
    const value = window.getSelection()?.toString() || selectedText;
    if (!value) return alert("Select PDF text first.");

    try {
      await navigator.clipboard.writeText(value);
      status("Text copied");
    } catch (_) {
      alert("Use Ctrl+C to copy the selected text.");
    }
  };

  // Page navigation
  $("prevPageBtn").onclick = async () => {
    if (!pdf || pageNumber <= 1) return;
    pageNumber--;
    selectedItem = null;
    clearSelection();
    await renderPage();
  };

  $("nextPageBtn").onclick = async () => {
    if (!pdf || pageNumber >= pdf.numPages) return;
    pageNumber++;
    selectedItem = null;
    clearSelection();
    await renderPage();
  };

  // Rotate page
  $("rotateBtn").onclick = async () => {
    if (!pdf) return;
    rotations[pageNumber] = ((rotations[pageNumber] || 0) + 90) % 360;
    await renderPage();
    status("Page rotated");
  };

  // Delete page from exported PDF
  $("deletePageBtn").onclick = async () => {
    if (!pdf) return;
    if (pdf.numPages - removedPages.size <= 1) {
      alert("At least one page must remain.");
      return;
    }
    if (!confirm("Delete this page from the downloaded PDF?")) return;

    removedPages.add(pageNumber);
    let next = pageNumber;
    while (next <= pdf.numPages && removedPages.has(next)) next++;
    if (next > pdf.numPages) next = pageNumber - 1;
    pageNumber = next;
    selectedItem = null;
    clearSelection();
    await renderPage();
  };

  // Export edited PDF
  $("downloadBtn").onclick = async () => {
    if (!pdf || !originalBytes || exporting) return;

    exporting = true;
    $("downloadBtn").disabled = true;

    try {
      status("Preparing PDF...");
      const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
      const output = await PDFDocument.load(originalBytes);

      const fonts = {
        regular: await output.embedFont(StandardFonts.Helvetica),
        bold: await output.embedFont(StandardFonts.HelveticaBold),
        italic: await output.embedFont(StandardFonts.HelveticaOblique),
        boldItalic: await output.embedFont(StandardFonts.HelveticaBoldOblique),
        times: await output.embedFont(StandardFonts.TimesRoman),
        courier: await output.embedFont(StandardFonts.Courier)
      };

      const pageNumbers = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        if (!removedPages.has(n)) pageNumbers.push(n);
      }

      for (let i = output.getPageCount() - 1; i >= 0; i--) {
        if (removedPages.has(i + 1)) output.removePage(i);
      }

      const outputPages = output.getPages();

      for (let i = 0; i < outputPages.length; i++) {
        const page = outputPages[i];
        const originalNumber = pageNumbers[i];
        const sourcePage = await pdf.getPage(originalNumber);
        const rotation = rotations[originalNumber] || 0;
        const base = sourcePage.getViewport({ scale: 1, rotation });

        const available = Math.max(280, $("editorArea").clientWidth - 32);
        const scale = Math.min(1.5, available / base.width);
        const vp = sourcePage.getViewport({ scale, rotation });

        const toPdf = (x, y) => vp.convertToPdfPoint(x, y);

        if (rotation) page.setRotation(degrees(rotation));

        for (const cover of covers.filter(c => c.page === originalNumber)) {
          const a = toPdf(cover.x, cover.y);
          const b = toPdf(cover.x + cover.width, cover.y + cover.height);

          page.drawRectangle({
            x: Math.min(a[0], b[0]),
            y: Math.min(a[1], b[1]),
            width: Math.abs(b[0] - a[0]),
            height: Math.abs(b[1] - a[1]),
            color: rgb(1, 1, 1)
          });
        }

        for (const item of added.filter(t => t.page === originalNumber)) {
          let font = fonts.regular;

          if (item.fontFamily === "Times New Roman") font = fonts.times;
          else if (item.fontFamily === "Courier New") font = fonts.courier;
          else if (item.bold && item.italic) font = fonts.boldItalic;
          else if (item.bold) font = fonts.bold;
          else if (item.italic) font = fonts.italic;

          const point = toPdf(item.x, item.y);
          const hex = item.color.replace("#", "");

          const color = rgb(
            parseInt(hex.slice(0, 2), 16) / 255,
            parseInt(hex.slice(2, 4), 16) / 255,
            parseInt(hex.slice(4, 6), 16) / 255
          );

          page.drawText(item.text, {
            x: point[0],
            y: point[1] - item.fontSize / scale,
            size: item.fontSize / scale,
            font,
            color
          });
        }
      }

      const bytes = await output.save();
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = "Paperly-Edited.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();

      setTimeout(() => URL.revokeObjectURL(url), 1500);
      status("Edited PDF downloaded");
    } catch (error) {
      console.error(error);
      alert("PDF export failed. Check the browser Console.");
      status("PDF export failed");
    } finally {
      exporting = false;
      $("downloadBtn").disabled = !pdf;
    }
  };

  // Keyboard shortcuts
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      selectedItem = null;
      drawOverlays();
    }

    if (event.key === "Delete" && selectedItem &&
        !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
      $("deleteTextBtn").click();
    }
  });

  // Initial state
  $("downloadBtn").disabled = true;
  $("pageInfo").textContent = "Page 0 / 0";
  status("Ready to open a PDF");

  window.addEventListener("resize", () => {
    if (pdf) renderPage().catch(console.error);
  });
})();