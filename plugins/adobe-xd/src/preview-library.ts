export const previewLibrary = `
  <main>
    <header class="panel-header"><h1>Adobe XD</h1><button type="button" id="open-editor" hidden>Export or manage</button></header>
    <p class="notice error" id="error" role="alert" hidden></p>
    <p class="notice" id="warning" role="status" hidden></p>
    <div class="preview-workspace">
      <form id="export-form">
        <label for="share-url">Adobe XD share URL</label>
        <div class="export-controls">
          <input id="share-url" type="url" placeholder="https://xd.adobe.com/view/…" maxlength="2000" required>
          <button class="primary" type="submit" id="export">Export preview</button>
        </div>
        <div class="export-feedback status-toast" hidden>
          <span id="status" role="status"></span>
          <button type="button" id="open-latest" class="open" aria-haspopup="menu" hidden>Open<span aria-hidden="true" class="chevron"></span></button>
        </div>
      </form>
      <section class="preview-library" aria-labelledby="saved-title">
        <div class="section-header">
          <h2 id="saved-title">Saved previews</h2>
          <div class="toolbar">
            <div class="view-switch" role="group" aria-label="Preview layout">
              <button type="button" id="grid" aria-pressed="true" title="Grid view"><span class="grid-icon" aria-hidden="true"></span>Grid</button>
              <button type="button" id="list" aria-pressed="false" title="List view"><span class="list-icon" aria-hidden="true"></span>List</button>
            </div>
            <button type="button" id="manage">Manage</button>
            <button type="button" id="refresh">Refresh</button>
          </div>
        </div>
        <div class="selection-bar" id="selection" hidden>
          <div class="toolbar" id="selection-edit">
            <button type="button" id="select-all">Select all</button>
            <span id="selection-count" role="status"></span>
            <button type="button" id="delete-selected" class="danger">Delete selected</button>
          </div>
          <div id="selection-confirm" hidden>
            <p id="confirm-message"></p>
            <div class="toolbar">
              <button type="button" id="cancel">Cancel</button>
              <button type="button" id="confirm" class="danger solid"></button>
            </div>
          </div>
        </div>
        <p id="empty" class="empty" hidden>No saved previews yet.</p>
        <ul id="previews" class="previews"></ul>
        <button type="button" id="show-more" hidden></button>
      </section>
    </div>
  </main>
  <div id="preview-menu" class="popup" role="menu" hidden></div>
`;
