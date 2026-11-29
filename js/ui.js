"use strict";

const items = [];

function renderItem(item) {
  const row = document.createElement("div");
  row.className = "item";

  if (item.error) {
    row.innerHTML = `
      <div></div>
      <div>
        <div class="name"></div>
        <div class="err"></div>
      </div>`;
    row.querySelector(".name").textContent = item.name;
    row.querySelector(".err").textContent = item.error;
    return row;
  }

  const isDocument = item.kind === "pdf";
  const thumb = isDocument ? '<span class="pdf-mark">PDF</span>' : '<img alt="">';

  row.innerHTML = `
    <div class="thumb">${thumb}</div>
    <div>
      <div class="name"></div>
      <div class="meta size"></div>
      <div class="meta tags"></div>
    </div>
    <div class="act"><a class="btn">Download</a></div>`;

  if (!isDocument) row.querySelector("img").src = item.url;

  row.querySelector(".name").textContent = item.name;
  row.querySelector(".size").textContent = isDocument
    ? `PDF · ${formatSize(item.before)} → ${formatSize(item.blob.size)}`
    : `${item.w}×${item.h} · ${formatSize(item.before)} → ${formatSize(item.blob.size)}`;

  const tags = row.querySelector(".tags");

  if (item.found.length) {
    tags.className = "meta tags found";
    tags.textContent = `Removed: ${item.found.join(", ")}`;
  } else {
    tags.className = "meta tags clean";
    tags.textContent = "No metadata blocks found. Saved clean anyway.";
  }

  const link = row.querySelector("a");
  link.href = item.url;
  link.download = item.out;

  return row;
}

function render() {
  const list = $("#list");
  list.textContent = "";
  items.forEach((item) => list.appendChild(renderItem(item)));

  $("#bar").hidden = items.length === 0;
  $("#count").textContent = `${items.length} ${items.length === 1 ? "file" : "files"}`;
}

async function addFiles(files) {
  for (const file of files) {
    const pdf = isPdfFile(file);
    if (!pdf && !file.type.startsWith("image/")) continue;

    try {
      items.push(pdf ? await cleanPdf(file) : await cleanImage(file));
    } catch (error) {
      items.push({
        name: file.name,
        error: pdf ? error.message || "This PDF couldn’t be cleaned." : "This file couldn’t be read as an image.",
      });
    }

    render();
  }
}

function clearAll() {
  items.forEach((item) => item.url && URL.revokeObjectURL(item.url));
  items.length = 0;
  render();
}

async function downloadAll() {
  for (const item of items) {
    if (item.error) continue;

    const link = document.createElement("a");
    link.href = item.url;
    link.download = item.out;
    document.body.appendChild(link);
    link.click();
    link.remove();

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const drop = $("#drop");

$("#file").addEventListener("change", (event) => {
  addFiles([...event.target.files]);
  event.target.value = "";
});

["dragenter", "dragover"].forEach((name) =>
  drop.addEventListener(name, (event) => {
    event.preventDefault();
    drop.classList.add("over");
  })
);

["dragleave", "drop"].forEach((name) =>
  drop.addEventListener(name, (event) => {
    event.preventDefault();
    drop.classList.remove("over");
  })
);

drop.addEventListener("drop", (event) => addFiles([...event.dataTransfer.files]));

$("#q").addEventListener("input", (event) => {
  $("#qv").textContent = event.target.value;
});

$("#clear").addEventListener("click", clearAll);
$("#all").addEventListener("click", downloadAll);
