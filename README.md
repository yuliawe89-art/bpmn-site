<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Редактор схем — BPMN и IDEF0</title>
  <link rel="stylesheet" href="css/styles.css" />
</head>
<body>
  <!-- Верхняя панель -->
  <header class="topbar">
    <div class="brand">
      <span class="logo">▦</span>
      <span class="brand-name">Редактор схем</span>
    </div>

    <div class="toolbar" id="toolbar">
      <div class="tool-group">
        <button class="tool" data-add="rect" title="Добавить прямоугольный блок">▭ Блок</button>
        <button class="tool" data-add="round" title="Добавить блок со скруглением">▢ Скруглённый</button>
        <button class="tool" data-add="circle" title="Добавить событие (кружок)">◯ Событие</button>
        <button class="tool" data-add="diamond" title="Добавить ромб (решение)">◇ Решение</button>
        <button class="tool" data-add="text" title="Добавить надпись">A Надпись</button>
        <button class="tool" data-add="lane" title="Добавить дорожку (роль)">▤ Дорожка</button>
      </div>

      <div class="tool-group">
        <button class="tool" id="btn-arrow" title="Нарисовать стрелку: кликните на исходный блок, затем на целевой">↗ Стрелка</button>
        <button class="tool" id="btn-line" title="Линия без стрелки">— Линия</button>
      </div>

      <div class="tool-group">
        <button class="tool" id="btn-delete" title="Удалить выбранный элемент (клавиша Delete)">🗑 Удалить</button>
        <button class="tool" id="btn-undo" title="Отменить (Ctrl+Z)">↶ Отмена</button>
        <button class="tool" id="btn-redo" title="Повторить (Ctrl+Y)">↷ Повтор</button>
      </div>

      <div class="tool-group">
        <button class="tool" id="btn-zoom-out" title="Уменьшить">−</button>
        <span id="zoom-label" class="zoom-label">100%</span>
        <button class="tool" id="btn-zoom-in" title="Увеличить">+</button>
        <button class="tool" id="btn-zoom-fit" title="Вписать в экран">⤢ Вписать</button>
      </div>

      <div class="tool-group">
        <button class="tool primary" id="btn-save" title="Сохранить в браузере">💾 Сохранить</button>
        <button class="tool" id="btn-export-json" title="Скачать файл схемы (.json)">⭳ Файл</button>
        <button class="tool" id="btn-import-json" title="Загрузить файл схемы (.json)">⭱ Открыть файл</button>
        <button class="tool" id="btn-export-png" title="Скачать как картинку PNG">🖼 PNG</button>
      </div>
    </div>
  </header>

  <div class="layout">
    <!-- Левая панель: список схем -->
    <aside class="sidebar">
      <div class="sidebar-section">
        <div class="sidebar-title">Мои схемы</div>
        <ul id="doc-list" class="doc-list"></ul>
      </div>

      <div class="sidebar-section">
        <div class="sidebar-title">Создать из шаблона</div>
        <button class="template-btn" data-template="bpmn">➕ BPMN: процесс закупки</button>
        <button class="template-btn" data-template="idef0-decomp">➕ IDEF0: декомпозиция A1–A5</button>
        <button class="template-btn" data-template="idef0-context">➕ IDEF0: контекст A0</button>
        <button class="template-btn" data-template="blank">➕ Пустая схема</button>
      </div>

      <div class="sidebar-hint">
        <b>Подсказки:</b>
        <ul>
          <li>Двойной клик по блоку — изменить текст.</li>
          <li>Перетаскивание — переместить.</li>
          <li>Уголки — изменить размер.</li>
          <li>Кнопка «Стрелка», затем клик по двум блокам — соединить.</li>
          <li>Delete — удалить выбранное.</li>
          <li>Тащить пустое поле — двигать холст.</li>
        </ul>
      </div>
    </aside>

    <!-- Холст -->
    <main class="canvas-wrap" id="canvas-wrap">
      <svg id="canvas" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <marker id="arrowhead" markerWidth="10" markerHeight="8" refX="9" refY="4"
                  orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0,0 L10,4 L0,8 z" fill="#222"></path>
          </marker>
        </defs>
        <g id="viewport">
          <g id="layer-lanes"></g>
          <g id="layer-connectors"></g>
          <g id="layer-shapes"></g>
          <g id="layer-ui"></g>
        </g>
      </svg>

      <!-- Поле для редактирования текста поверх холста -->
      <textarea id="text-editor" class="text-editor hidden" spellcheck="false"></textarea>
    </main>

    <!-- Правая панель свойств -->
    <aside class="props" id="props">
      <div class="props-empty" id="props-empty">Выберите элемент, чтобы увидеть его свойства.</div>

      <div class="props-body hidden" id="props-body">
        <label class="field">
          <span>Текст</span>
          <textarea id="prop-text" rows="3"></textarea>
        </label>

        <div class="field-row">
          <label class="field">
            <span>Цвет заливки</span>
            <input type="color" id="prop-fill" value="#ffffff" />
          </label>
          <label class="field">
            <span>Цвет линии</span>
            <input type="color" id="prop-stroke" value="#222222" />
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span>Размер текста</span>
            <input type="number" id="prop-fontsize" min="6" max="48" value="13" />
          </label>
          <label class="field">
            <span>Толщина линии</span>
            <input type="number" id="prop-strokewidth" min="1" max="10" value="1" />
          </label>
        </div>

        <label class="field" id="field-dash">
          <span>Стиль линии</span>
          <select id="prop-dash">
            <option value="">Сплошная</option>
            <option value="6 4">Пунктир</option>
            <option value="2 3">Точки</option>
          </select>
        </label>

        <div class="field-row">
          <label class="field"><span>X</span><input type="number" id="prop-x" /></label>
          <label class="field"><span>Y</span><input type="number" id="prop-y" /></label>
        </div>
        <div class="field-row" id="field-size">
          <label class="field"><span>Ширина</span><input type="number" id="prop-w" /></label>
          <label class="field"><span>Высота</span><input type="number" id="prop-h" /></label>
        </div>

        <div class="field-row">
          <button class="tool" id="prop-front" title="На передний план">⬆ Вперёд</button>
          <button class="tool" id="prop-back" title="На задний план">⬇ Назад</button>
        </div>
      </div>
    </aside>
  </div>

  <div class="statusbar" id="statusbar">Готово.</div>

  <input type="file" id="file-input" accept="application/json,.json" class="hidden" />

  <script src="js/templates.js"></script>
  <script src="js/app.js"></script>
</body>
</html>
