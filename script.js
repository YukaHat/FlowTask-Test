// ==========================================
// TASKFLOW PRO - QUẢN LÝ CÔNG VIỆC
// ==========================================

const DB = {
    users: "tf_users",
    tasks: "tf_tasks",
    projects: "tf_projects",
    current: "tf_current",
    notifications: "tf_notifications"
};

let users = read(DB.users, []);
let tasks = read(DB.tasks, []);
let projects = read(DB.projects, []);
let notifications = read(DB.notifications, []);

let currentUser = localStorage.getItem(DB.current) || "";
let authMode = "login";
let editingId = null;
let activeDetailId = null;
let activeProjectId = null;
let calendarDate = new Date();

function read(key, fallback) {
    try {
        const data = JSON.parse(localStorage.getItem(key));
        return data ?? fallback;
    } catch {
        return fallback;
    }
}

function persist() {
    queueMicrotask(syncDeadlinesToSW);
    localStorage.setItem(DB.users, JSON.stringify(users));
    localStorage.setItem(DB.tasks, JSON.stringify(tasks));
    localStorage.setItem(DB.projects, JSON.stringify(projects));
    localStorage.setItem(DB.notifications, JSON.stringify(notifications));
}

function uid() {
    return Date.now() + Math.floor(Math.random() * 100000);
}

function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

// ----- Helper giao diện: icon SVG, badge, thuộc tính bàn phím -----
const ic = (name, cls = "") =>
    `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const CLICKABLE = 'role="button" tabindex="0" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();this.click()}"';

function statusBadge(status) {
    const icon = { todo: "circle", doing: "half", done: "check-circle" }[status] || "circle";
    return `<span class="status-badge st-${esc(status)}">${ic(icon)}${statusText(status)}</span>`;
}

function priorityBadge(priority) {
    const icon = { "Cao": "arrow-up", "Trung bình": "minus", "Thấp": "arrow-down" }[priority] || "minus";
    return `<span class="priority priority-${esc(String(priority).replace(" ", "-"))}">${ic(icon)}${esc(priority)}</span>`;
}

function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function toggleTheme() {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("tf_theme", next); } catch { /* bỏ qua */ }
    document.querySelector(".theme-toggle")?.setAttribute("aria-pressed", String(next === "dark"));

    const dash = document.getElementById("dashboard");
    if (currentUser && dash && !dash.hidden) renderDashboard();
}

function debounce(fn, ms = 200) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
const debouncedBoard = debounce(() => renderBoard());
const debouncedList = debounce(() => renderList());
document.querySelector(".theme-toggle")?.setAttribute("aria-pressed", String(document.documentElement.dataset.theme === "dark"));

function dateToday() {
    return localDate(new Date());
}

function localDate(d) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function formatDate(date) {
    if (!date) return "Chưa đặt";
    const parts = date.split("-");
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function myTasks() {
    return tasks.filter(t =>
        t.owner === currentUser || t.assignee === currentUser
    );
}

function myProjects() {
    return projects.filter(p =>
        p.owner === currentUser ||
        (p.members || []).includes(currentUser)
    );
}

function isProjectMember(project, username) {
    return project &&
        (project.owner === username ||
         (project.members || []).includes(username));
}

function findTask(id) {
    return tasks.find(t => t.id === Number(id));
}

function findProject(id) {
    return projects.find(p => p.id === Number(id));
}

function projectTitle(id) {
    const p = findProject(id);
    return p ? p.name : "Cá nhân";
}

function canManageTask(task) {
    return task && (task.owner === currentUser || task.assignee === currentUser);
}

// ==========================================
// ĐĂNG NHẬP / ĐĂNG KÝ
// ==========================================

function setAuthMode(mode) {
    authMode = mode;
    document.getElementById("authSubmit").textContent =
        mode === "login" ? "Đăng nhập" : "Tạo tài khoản";

    const tabLogin = document.getElementById("tabLogin");
    const tabRegister = document.getElementById("tabRegister");
    tabLogin?.classList.toggle("active", mode === "login");
    tabRegister?.classList.toggle("active", mode === "register");
    tabLogin?.setAttribute("aria-pressed", String(mode === "login"));
    tabRegister?.setAttribute("aria-pressed", String(mode === "register"));

    const title = document.getElementById("authTitle");
    const sub = document.getElementById("authSub");
    if (title) title.textContent = mode === "login" ? "Chào mừng trở lại" : "Tạo tài khoản mới";
    if (sub) sub.textContent = mode === "login"
        ? "Đăng nhập để tiếp tục quản lý công việc của bạn."
        : "Đăng ký miễn phí để bắt đầu theo dõi công việc.";
    document.getElementById("authPass").autocomplete =
        mode === "login" ? "current-password" : "new-password";

    const error = document.getElementById("authError");
    error.style.color = "";
    error.textContent = "";
}

async function hashPass(name, pass) {
    if (!(window.crypto && crypto.subtle)) throw new Error("no-subtle");
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", iterations: 100000, salt: enc.encode("tf:" + name.toLowerCase()) }, key, 256);
    return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function authenticate() {
    const name = document.getElementById("authName").value.trim();
    const pass = document.getElementById("authPass").value;
    const error = document.getElementById("authError");

    error.style.color = "";
    error.textContent = "";

    if (name.length < 3 || pass.length < 4) {
        error.textContent = "Tên tài khoản cần ít nhất 3 ký tự, mật khẩu ít nhất 4 ký tự.";
        return;
    }

    if (authMode === "register") {
        if (users.some(u => u.name.toLowerCase() === name.toLowerCase())) {
            error.textContent = "Tên tài khoản đã tồn tại.";
            return;
        }

        try { users.push({ name, hash: await hashPass(name, pass) }); }
        catch { error.textContent = "Trình duyệt cần HTTPS để bảo vệ mật khẩu."; return; }
        persist();

        setAuthMode("login");
        error.style.color = "var(--success-text)";
        error.textContent = "Đăng ký thành công! Hãy đăng nhập.";
        return;
    }

    let user = null;
    try {
        const h = await hashPass(name, pass);
        user = users.find(u => u.name === name && (u.hash ? u.hash === h : u.pass === pass));
        if (user && !user.hash) { user.hash = h; delete user.pass; persist(); }
    } catch { error.textContent = "Trình duyệt cần HTTPS để bảo vệ mật khẩu."; return; }

    if (!user) {
        error.textContent = "Tên tài khoản hoặc mật khẩu không đúng.";
        return;
    }

    currentUser = name;
    localStorage.setItem(DB.current, name);
    startApp();
}

function logout() {
    if (!confirm("Bạn muốn đăng xuất?")) return;
    currentUser = "";
    localStorage.removeItem(DB.current);
    document.getElementById("app").hidden = true;
    document.getElementById("authScreen").style.display = "flex";
}

function startApp() {
    document.getElementById("authScreen").style.display = "none";
    document.getElementById("app").hidden = false;

    document.getElementById("userName").textContent = currentUser;
    document.getElementById("userAvatar").textContent =
        currentUser.charAt(0).toUpperCase();

    document.getElementById("accountInfo").textContent =
        "Tài khoản đang đăng nhập: " + currentUser;

    checkNotifications();
    updateNoticeCount();
    syncDeadlinesToSW();
    pushStatusText();
    showPage("dashboard");
}

// ==========================================
// ĐIỀU HƯỚNG
// ==========================================

function showPage(page) {
    document.querySelectorAll(".page").forEach(p => {
        p.hidden = p.id !== page;
    });

    document.querySelectorAll(".nav").forEach(b => {
        b.classList.toggle("active", b.dataset.page === page);
        if (b.dataset.page === page) b.setAttribute("aria-current", "page");
        else b.removeAttribute("aria-current");
    });

    const names = {
        dashboard: "Tổng quan",
        board: "Bảng Kanban",
        list: "Danh sách công việc",
        calendar: "Lịch biểu",
        projects: "Dự án & Nhóm",
        notifications: "Thông báo",
        settings: "Cài đặt & Dữ liệu"
    };

    document.getElementById("pageName").textContent = names[page] || "";

    if (page === "dashboard") renderDashboard();
    if (page === "board") {
        updateBoardProjects();
        renderBoard();
    }
    if (page === "list") renderList();
    if (page === "calendar") renderCalendar();
    if (page === "projects") renderProjects();
    if (page === "notifications") renderNotifications();
}

document.querySelectorAll(".nav").forEach(button => {
    button.addEventListener("click", () => {
        showPage(button.dataset.page);
    });
});

// ==========================================
// TẠO VÀ CHỈNH SỬA CÔNG VIỆC
// ==========================================

function openTask(id = null) {
    editingId = id;

    document.getElementById("taskModalTitle").textContent =
        id ? "Chỉnh sửa công việc" : "Tạo công việc mới";

    const task = id ? findTask(id) : null;

    if (id && (!task || task.owner !== currentUser)) {
        alert("Bạn không có quyền chỉnh sửa công việc này.");
        return;
    }

    const projectSelect = document.getElementById("fProject");
    const memberSelect = document.getElementById("fAssignee");

    projectSelect.innerHTML =
        '<option value="">Công việc cá nhân</option>' +
        myProjects().map(p =>
            `<option value="${p.id}">${esc(p.name)}</option>`
        ).join("");

    memberSelect.innerHTML =
        `<option value="${esc(currentUser)}">${esc(currentUser)}</option>` +
        users.filter(u => u.name !== currentUser).map(u =>
            `<option value="${esc(u.name)}">${esc(u.name)}</option>`
        ).join("");

    document.getElementById("fTitle").value = task?.title || "";
    document.getElementById("fDesc").value = task?.desc || "";
    document.getElementById("fProject").value = task?.projectId || "";
    document.getElementById("fAssignee").value = task?.assignee || currentUser;
    document.getElementById("fStatus").value = task?.status || "todo";
    document.getElementById("fPriority").value = task?.priority || "Trung bình";
    document.getElementById("fStart").value = task?.start || "";
    document.getElementById("fDue").value = task?.due || "";
    document.getElementById("fLabels").value =
        (task?.labels || []).join(", ");

    document.getElementById("taskModal").classList.add("show");
}

function closeTask() {
    document.getElementById("taskModal").classList.remove("show");
}

function saveTask() {
    const title = document.getElementById("fTitle").value.trim();
    const rawProjectId = document.getElementById("fProject").value;
    const projectId = rawProjectId ? Number(rawProjectId) : null;
    const assignee = document.getElementById("fAssignee").value;

    if (!title) {
        alert("Vui lòng nhập tên công việc.");
        return;
    }

    if (projectId) {
        const project = findProject(projectId);

        if (!isProjectMember(project, currentUser) ||
            !isProjectMember(project, assignee)) {
            alert("Người phụ trách phải là thành viên của dự án.");
            return;
        }
    }

    const start = document.getElementById("fStart").value;
    const due = document.getElementById("fDue").value;

    if (start && due && due < start) {
        alert("Ngày kết thúc không được trước ngày bắt đầu.");
        return;
    }

    const data = {
        title,
        desc: document.getElementById("fDesc").value.trim(),
        projectId,
        assignee,
        status: document.getElementById("fStatus").value,
        priority: document.getElementById("fPriority").value,
        start,
        due,
        labels: document.getElementById("fLabels").value
            .split(",").map(x => x.trim()).filter(Boolean)
    };

    if (editingId) {
        const task = findTask(editingId);
        if (!task || task.owner !== currentUser) return;

        const oldAssignee = task.assignee;
        Object.assign(task, data);

        if (oldAssignee !== assignee && assignee !== currentUser) {
            addNotification(assignee, "Được phân công công việc",
                `Bạn được giao công việc: ${title}`, task.id);
        }
        addActivity(task, "Cập nhật thông tin công việc");
    } else {
        const task = {
            id: uid(),
            owner: currentUser,
            createdAt: new Date().toISOString(),
            checklist: [],
            comments: [],
            activity: [],
            ...data
        };

        tasks.push(task);
        addActivity(task, "Tạo công việc mới");

        if (assignee !== currentUser) {
            addNotification(assignee, "Công việc mới",
                `Bạn được giao: ${title}`, task.id);
        }
    }

    persist();
    closeTask();
    refreshViews();
}

function editTask(id) {
    openTask(id);
}

function deleteTask(id) {
    const task = findTask(id);

    if (!task || task.owner !== currentUser) {
        alert("Bạn không có quyền xóa công việc này.");
        return;
    }

    if (!confirm(`Xóa công việc "${task.title}"?`)) return;

    tasks = tasks.filter(t => t.id !== Number(id));
    persist();
    refreshViews();
}

function updateStatus(id, status) {
    const task = findTask(id);
    if (!canManageTask(task)) return;

    task.status = status;
    addActivity(task, "Đổi trạng thái thành " + statusText(status));

    persist();
    refreshViews();
}

function statusText(status) {
    return {
        todo: "Chưa làm",
        doing: "Đang làm",
        done: "Hoàn thành"
    }[status] || status;
}

function refreshViews() {
    checkNotifications();
    updateNoticeCount();

    const current = document.querySelector(".page:not([hidden])");
    if (current) showPage(current.id);
}

// ==========================================
// HIỂN THỊ THẺ CÔNG VIỆC
// ==========================================

function taskCard(t) {
    const checklist = t.checklist || [];
    const completed = checklist.filter(x => x.done).length;
    const progress = checklist.length ? Math.round((completed / checklist.length) * 100) : 0;
    const canMove = canManageTask(t);

    return `
    <article class="task-card" draggable="true" tabindex="0"
        aria-label="Công việc: ${esc(t.title)}"
        ondragstart="dragStart(event,${t.id})"
        onclick="openDetail(${t.id})"
        onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openDetail(${t.id})}">

        <div>
            ${(t.labels || []).map(x =>
                `<span class="label-chip">${esc(x)}</span>`
            ).join("")}
        </div>

        <h4>${esc(t.title)}</h4>
        <p>${esc(t.desc || "Không có mô tả")}</p>

        ${checklist.length ? `
        <div class="card-progress" title="${completed}/${checklist.length} hoàn thành">
            <span style="width:${progress}%"></span>
        </div>` : ""}

        <div class="task-meta">
            ${priorityBadge(t.priority)}
            <span>${ic("user")}@${esc(t.assignee)}</span>
        </div>

        <div class="task-meta">
            <span>${ic("calendar")}${formatDate(t.due)}</span>
            <span>${ic("check")}${completed}/${checklist.length}</span>
        </div>

        ${canMove ? `
        <label class="card-move" onclick="event.stopPropagation()">
            Chuyển đến
            <select aria-label="Chuyển trạng thái công việc ${esc(t.title)}"
                    onchange="updateStatus(${t.id},this.value)">
                ${columns.map(c =>
                    `<option value="${c.id}" ${c.id === t.status ? "selected" : ""}>${c.title}</option>`
                ).join("")}
            </select>
        </label>` : ""}
    </article>`;
}

// ==========================================
// KANBAN KÉO THẢ
// ==========================================

const columns = [
    { id: "todo", title: "Chưa làm" },
    { id: "doing", title: "Đang thực hiện" },
    { id: "done", title: "Hoàn thành" }
];

function updateBoardProjects() {
    const select = document.getElementById("boardProject");
    const old = select.value;

    select.innerHTML = '<option value="all">Tất cả dự án</option>' +
        myProjects().map(p =>
            `<option value="${p.id}">${esc(p.name)}</option>`
        ).join("");

    select.value = old || "all";
}

function renderBoard() {
    const keyword = document.getElementById("boardSearch").value.toLowerCase();
    const project = document.getElementById("boardProject").value;

    const list = myTasks().filter(t =>
        t.title.toLowerCase().includes(keyword) &&
        (project === "all" || String(t.projectId) === project)
    );

    document.getElementById("kanban").innerHTML =
        columns.map(col => {
            const items = list.filter(t => t.status === col.id);

            return `
            <div class="kanban-column col-${col.id}">
                <div class="column-title">
                    <span class="col-label"><i class="col-dot"></i> ${col.title}</span>
                    <span class="col-count">${items.length}</span>
                </div>

                <div class="drop-zone"
                    data-status="${col.id}"
                    ondragover="allowDrop(event)"
                    ondragleave="leaveDrop(event)"
                    ondrop="dropTask(event,'${col.id}')">

                    ${items.map(taskCard).join("") ||
                        '<p class="muted" style="text-align:center;padding:24px 0">Kéo thả công việc vào đây</p>'}
                </div>
            </div>`;
        }).join("");
}

let draggedTaskId = null;

function dragStart(event, id) {
    draggedTaskId = id;
    event.dataTransfer.setData("text/plain", String(id));
    event.dataTransfer.effectAllowed = "move";
}

function allowDrop(event) {
    event.preventDefault();
    event.currentTarget.classList.add("drag-over");
}

function leaveDrop(event) {
    event.currentTarget.classList.remove("drag-over");
}

function dropTask(event, status) {
    event.preventDefault();
    event.currentTarget.classList.remove("drag-over");

    const id = Number(event.dataTransfer.getData("text/plain")) ||
        draggedTaskId;

    const task = findTask(id);

    if (canManageTask(task)) {
        updateStatus(id, status);
    }
}

// ==========================================
// DANH SÁCH VÀ BỘ LỌC
// ==========================================

function renderList() {
    const keyword = document.getElementById("listSearch").value.toLowerCase();
    const status = document.getElementById("listStatus").value;
    const priority = document.getElementById("listPriority").value;
    const sort = document.getElementById("listSort").value;

    let list = myTasks().filter(t =>
        t.title.toLowerCase().includes(keyword) &&
        (status === "all" || t.status === status) &&
        (priority === "all" || t.priority === priority)
    );

    if (sort === "date") {
        list.sort((a, b) =>
            (a.due || "9999").localeCompare(b.due || "9999")
        );
    } else if (sort === "priority") {
        const order = { Cao: 1, "Trung bình": 2, Thấp: 3 };
        list.sort((a, b) => (order[a.priority] || 9) - (order[b.priority] || 9));
    } else {
        list.sort((a, b) => b.id - a.id);
    }

    document.getElementById("taskTable").innerHTML =
        list.map(t => `
        <tr onclick="openDetail(${t.id})" style="cursor:pointer">
            <td><b>${esc(t.title)}</b></td>
            <td>${esc(projectTitle(t.projectId))}</td>
            <td>@${esc(t.assignee)}</td>
            <td>${priorityBadge(t.priority)}</td>
            <td>${formatDate(t.due)}</td>
            <td>${statusBadge(t.status)}</td>
            <td>
                <button aria-label="Xem chi tiết: ${esc(t.title)}" onclick="event.stopPropagation();openDetail(${t.id})">Xem</button>
                ${t.owner === currentUser ?
                    `<button aria-label="Sửa: ${esc(t.title)}" onclick="event.stopPropagation();editTask(${t.id})">Sửa</button>
                     <button class="del" aria-label="Xóa: ${esc(t.title)}" onclick="event.stopPropagation();deleteTask(${t.id})">Xóa</button>` : ""}
            </td>
        </tr>
        `).join("") ||
        '<tr><td colspan="7" class="muted" style="text-align:center;padding:24px">Không có công việc phù hợp.</td></tr>';
}

// ==========================================
// DASHBOARD VÀ BIỂU ĐỒ
// ==========================================

function renderDashboard() {
    const list = myTasks();

    const total = list.length;
    const todo = list.filter(t => t.status === "todo").length;
    const doing = list.filter(t => t.status === "doing").length;
    const done = list.filter(t => t.status === "done").length;

    document.getElementById("statTotal").textContent = total;
    document.getElementById("statTodo").textContent = todo;
    document.getElementById("statDoing").textContent = doing;
    document.getElementById("statDone").textContent = done;

    const percent = total ? Math.round(done / total * 100) : 0;

    document.getElementById("progressPercent").textContent = percent + "%";
    document.getElementById("progressText").textContent =
        `${done} / ${total} công việc hoàn thành`;

    document.getElementById("progressCircle").style.background =
        `conic-gradient(var(--primary) ${percent}%, var(--track) ${percent}%)`;

    document.getElementById("recentTasks").innerHTML =
        list.slice().sort((a, b) => b.id - a.id)
            .slice(0, 5).map(t => `
            <div class="notification" ${CLICKABLE} onclick="openDetail(${t.id})">
                <div>
                    <b>${esc(t.title)}</b>
                    <p>${esc(projectTitle(t.projectId))} · @${esc(t.assignee)}</p>
                </div>
                ${statusBadge(t.status)}
            </div>
            `).join("") || '<p class="muted" style="padding:12px 0">Chưa có công việc nào.</p>';

    renderDonut([
        { label: "Chưa làm", v: todo, c: "var(--st-todo-fg)" },
        { label: "Đang làm", v: doing, c: "var(--st-doing-fg)" },
        { label: "Hoàn thành", v: done, c: "var(--st-done-fg)" }
    ]);
}

function renderDonut(parts) {
    const R = 70, C = 2 * Math.PI * R;
    const total = parts.reduce((n, p) => n + p.v, 0);
    let offset = 0;
    const arcs = parts.filter(p => p.v > 0).map(p => {
        const len = p.v / total * C;
        const el = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${p.c}" stroke-width="28" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)"/>`;
        offset += len;
        return el;
    }).join("");
    const summary = "Phân bổ công việc: " + parts.map(p => `${p.label} ${p.v}`).join(", ");
    document.getElementById("statusChart").innerHTML = `
        <svg viewBox="0 0 200 200" role="img" aria-label="${esc(summary)}">
            <circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--track)" stroke-width="28"/>${arcs}
        </svg>
        <ul class="donut-legend">${parts.map(p => `<li><i style="background:${p.c}"></i>${p.label}: <b>${p.v}</b></li>`).join("")}</ul>`;
}

// ==========================================
// LỊCH CÔNG VIỆC
// ==========================================

function moveMonth(direction) {
    calendarDate.setDate(1);
    calendarDate.setMonth(calendarDate.getMonth() + direction);
    renderCalendar();
}

function renderCalendar() {
    const grid = document.getElementById("calendarGrid");
    const monthLabel = document.getElementById("calendarMonth");

    if (!grid || !monthLabel) return;

    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();

    monthLabel.textContent = `Tháng ${month + 1} / ${year}`;

    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);

    const weekdays = ["Thứ 2", "Thứ 3", "Thứ 4",
                      "Thứ 5", "Thứ 6", "Thứ 7", "CN"];

    let html = weekdays.map(day =>
        `<div class="calendar-cell head">${day}</div>`
    ).join("");

    const startOffset = (firstDay.getDay() + 6) % 7;
    const userTasks = myTasks();
    const today = dateToday();

    for (let i = 0; i < startOffset; i++) {
        html += `<div class="calendar-cell other-month"></div>`;
    }

    for (let day = 1; day <= lastDay.getDate(); day++) {
        const date = [
            year,
            String(month + 1).padStart(2, "0"),
            String(day).padStart(2, "0")
        ].join("-");

        const dayTasks = userTasks.filter(t => t.due === date);

        const taskHTML = dayTasks.slice(0, 3).map(t => `
            <button type="button" class="calendar-task st-${esc(t.status)}"
                 title="${esc(t.title)}" onclick="openDetail(${t.id})">
                ${esc(t.title)}
            </button>
        `).join("");

        const more = dayTasks.length > 3
            ? `<div class="calendar-empty">+${dayTasks.length - 3} tác vụ khác</div>`
            : "";

        html += `
            <div class="calendar-cell ${date === today ? "today" : ""}" ${date === today ? 'aria-current="date"' : ""}>
                <div class="day-number">${day}</div>
                ${taskHTML}
                ${more}
                ${dayTasks.length === 0
                    ? `<div class="calendar-empty">Trống</div>`
                    : ""}
            </div>
        `;
    }

    grid.innerHTML = html;
}

// ==========================================
// QUẢN LÝ DỰ ÁN VÀ THÀNH VIÊN
// ==========================================

function createProject() {
    const name = document.getElementById("projectName").value.trim();
    const desc = document.getElementById("projectDesc").value.trim();

    if (!name) return alert("Hãy nhập tên dự án.");

    projects.push({
        id: uid(),
        name,
        desc,
        owner: currentUser,
        members: [currentUser],
        createdAt: new Date().toISOString()
    });

    document.getElementById("projectName").value = "";
    document.getElementById("projectDesc").value = "";

    persist();
    renderProjects();
}

function renderProjects() {
    document.getElementById("projectList").innerHTML =
        myProjects().map(p => {
            const count = tasks.filter(t => Number(t.projectId) === p.id).length;
            const members = p.members || [];

            return `
            <div class="project-card">
                <h3>${ic("folder")}${esc(p.name)}</h3>
                <p>${esc(p.desc || "Chưa có mô tả")}</p>
                <p class="pc-meta"><span>${ic("users")}${members.length} thành viên</span><span>${ic("tasks")}${count} công việc</span></p>
                <p>Quản lý: <b>@${esc(p.owner)}</b></p>
                <div class="pc-actions">
                    <button class="btn" onclick="openMember(${p.id})">${ic("plus")}Thành viên</button>
                    ${p.owner === currentUser ?
                        `<button class="btn danger" onclick="deleteProject(${p.id})">Xóa dự án</button>` : ""}
                </div>
            </div>`;
        }).join("") || '<p class="muted">Chưa có dự án nào.</p>';

    document.getElementById("memberList").innerHTML =
        users.map(u => `
        <div class="member-row">
            <span><span class="avatar" aria-hidden="true">${esc(u.name.charAt(0).toUpperCase())}</span><b>${esc(u.name)}</b></span>
            <span class="status-badge">Thành viên hệ thống</span>
        </div>
        `).join("");
}

function deleteProject(id) {
    const project = findProject(id);

    if (!project || project.owner !== currentUser) return;
    if (!confirm("Xóa dự án? Các công việc sẽ chuyển về cá nhân.")) return;

    tasks.forEach(t => {
        if (Number(t.projectId) === project.id) t.projectId = null;
    });

    projects = projects.filter(p => p.id !== project.id);
    persist();
    renderProjects();
}

function openMember(id) {
    const project = findProject(id);

    if (!project || project.owner !== currentUser) {
        alert("Chỉ chủ dự án mới có quyền thêm thành viên.");
        return;
    }

    activeProjectId = id;
    document.getElementById("newMember").value = "";
    document.getElementById("memberModal").classList.add("show");
}

function closeMember() {
    document.getElementById("memberModal").classList.remove("show");
}

function addMember() {
    const name = document.getElementById("newMember").value.trim();
    const project = findProject(activeProjectId);

    if (!project || project.owner !== currentUser) return;
    if (!users.some(u => u.name === name)) {
        alert("Tài khoản chưa được đăng ký.");
        return;
    }

    if (project.members.includes(name)) {
        alert("Thành viên đã có trong dự án.");
        return;
    }

    project.members.push(name);

    addNotification(name, "Được mời tham gia dự án",
        `Bạn đã được thêm vào dự án ${project.name}`, null);

    persist();
    closeMember();
    renderProjects();
}

// ==========================================
// CHI TIẾT - CHECKLIST - BÌNH LUẬN
// ==========================================

function openDetail(id) {
    const t = findTask(id);
    if (!t) return;

    activeDetailId = t.id;

    const checklist = t.checklist || [];
    const completed = checklist.filter(x => x.done).length;
    const editable = canManageTask(t);

    document.getElementById("detailContent").innerHTML = `
        <h2>${esc(t.title)}</h2>
        <p class="muted" style="margin-top:4px">${esc(t.desc || "Không có mô tả")}</p>

        <div class="detail-section">
            <div class="detail-item">Dự án: <b>${esc(projectTitle(t.projectId))}</b></div>
            <div class="detail-item">Người phụ trách: <b>@${esc(t.assignee)}</b></div>
            <div class="detail-item">Trạng thái: ${statusBadge(t.status)}</div>
            <div class="detail-item">Ưu tiên: ${priorityBadge(t.priority)}</div>
            <div class="detail-item">Thời hạn: <b>${formatDate(t.due)}</b></div>
        </div>

        <div class="detail-section">
            <h3>Checklist (${completed}/${checklist.length})</h3>
            <div id="checklistItems">
                ${checklist.map((item, index) => `
                    <div class="detail-item">
                        <input type="checkbox" aria-label="Hoàn thành: ${esc(item.text)}" ${item.done ? "checked" : ""}
                            ${editable ? "" : "disabled"}
                            onchange="toggleChecklist(${index},this.checked)">
                        <span style="${item.done ? "text-decoration:line-through;opacity:0.6" : ""}">${esc(item.text)}</span>
                        ${editable ? `<button aria-label="Xóa mục: ${esc(item.text)}" onclick="removeChecklist(${index})">${ic("x")}</button>` : ""}
                    </div>
                `).join("")}
            </div>
            ${editable ? `
            <div class="inline-form">
                <input id="newChecklist" aria-label="Thêm công việc con" placeholder="Thêm công việc con..."
                       onkeydown="if(event.key==='Enter') addChecklist()">
                <button class="btn primary" onclick="addChecklist()">Thêm</button>
            </div>` : ""}
        </div>

        <div class="detail-section">
            <h3>Bình luận</h3>
            <div id="comments">
                ${(t.comments || []).map(c => `
                    <div class="comment">
                        <b>@${esc(c.user)}</b>
                        <p>${esc(c.text)}</p>
                        <small>${esc(c.time)}</small>
                    </div>
                `).join("") || '<p class="muted">Chưa có bình luận.</p>'}
            </div>
            <textarea id="commentText" rows="2" aria-label="Nội dung bình luận" placeholder="Viết bình luận..."></textarea>
            <button class="btn primary" onclick="addComment()">Gửi bình luận</button>
        </div>

        <div class="detail-section">
            <h3>Lịch sử hoạt động</h3>
            ${(t.activity || []).slice().reverse().map(a => `
                <div class="detail-item">
                    <span><b>@${esc(a.user)}</b>: ${esc(a.text)} <small class="muted">(${esc(a.time)})</small></span>
                </div>
            `).join("") || '<p class="muted">Chưa có hoạt động.</p>'}
        </div>

        <div class="modal-footer">
            ${t.owner === currentUser ?
                `<button class="btn" onclick="closeDetail();editTask(${t.id})">Chỉnh sửa</button>` : ""}
            <button class="btn" onclick="closeDetail()">Đóng</button>
        </div>
    `;

    document.getElementById("detailModal").classList.add("show");
}

function closeDetail() {
    document.getElementById("detailModal").classList.remove("show");
    activeDetailId = null;
    refreshViews();
}

function addActivity(task, text) {
    if (!task.activity) task.activity = [];

    task.activity.push({
        user: currentUser,
        text,
        time: new Date().toLocaleString("vi-VN")
    });
}

function toggleChecklist(index, checked) {
    const t = findTask(activeDetailId);
    if (!canManageTask(t)) return;

    t.checklist[index].done = checked;
    addActivity(t, "Cập nhật checklist");
    persist();
    openDetail(t.id);
}

function addChecklist() {
    const t = findTask(activeDetailId);
    const input = document.getElementById("newChecklist");
    const text = input.value.trim();

    if (!canManageTask(t) || !text) return;

    if (!t.checklist) t.checklist = [];

    t.checklist.push({ text, done: false });
    addActivity(t, "Thêm công việc con");
    persist();
    openDetail(t.id);
}

function removeChecklist(index) {
    const t = findTask(activeDetailId);
    if (!canManageTask(t)) return;

    t.checklist.splice(index, 1);
    persist();
    openDetail(t.id);
}

function addComment() {
    const t = findTask(activeDetailId);
    const input = document.getElementById("commentText");
    const text = input.value.trim();

    if (!t || !text) return;

    if (!t.comments) t.comments = [];

    t.comments.push({
        user: currentUser,
        text,
        time: new Date().toLocaleString("vi-VN")
    });

    addActivity(t, "Thêm bình luận");
    persist();
    openDetail(t.id);
}

// ==========================================
// THÔNG BÁO
// ==========================================

function addNotification(target, title, message, taskId, key = null, type = "info") {
    notifications.push({
        id: uid(),
        target,
        title,
        message,
        taskId,
        key,
        type,
        read: false,
        createdAt: new Date().toLocaleString("vi-VN")
    });
    if (target === currentUser) notifyOS(title, message, key || "n-" + notifications[notifications.length - 1].id, taskId);
}

function checkNotifications() {
    const today = dateToday();
    let changed = false;

    myTasks().forEach(t => {
        if (!t.due || t.status === "done") return;

        const days = Math.round(
            (new Date(t.due + "T00:00:00") -
             new Date(today + "T00:00:00")) / 86400000
        );

        const type = days < 0 ? "overdue" : days <= 2 ? "soon" : null;
        if (!type) return;

        const key = `deadline-${t.id}-${type}-${t.due}`;
        const exists = notifications.some(n =>
            n.target === currentUser && n.key === key
        );

        if (!exists) {
            addNotification(
                currentUser,
                type === "overdue" ? "Công việc quá hạn" : "Sắp đến hạn",
                `${t.title} — ${days < 0 ? "Quá hạn " + Math.abs(days) + " ngày" : "Còn " + days + " ngày"}`,
                t.id,
                key,
                type
            );
            changed = true;
        }
    });

    if (changed) persist();
}

function updateNoticeCount() {
    const unread = notifications.filter(
        n => n.target === currentUser && !n.read
    ).length;

    const badge = document.getElementById("noticeCount");
    if (badge) {
        badge.textContent = unread;
        badge.hidden = unread === 0;
    }
}

function renderNotifications() {
    const container = document.getElementById("notificationList");
    if (!container) return;

    const list = notifications
        .filter(n => n.target === currentUser)
        .slice()
        .reverse();

    container.innerHTML = list.map(n => `
        <div class="notification ${n.read ? "" : "unread"} ${esc(n.type || "")}" ${CLICKABLE}
             onclick="readNotification(${n.id})">
            <div class="n-body">
                <span class="n-ic">${ic(n.type === "overdue" ? "alert" : n.type === "soon" ? "clock" : "bell")}</span>
                <div>
                    <b>${esc(n.title)}</b>
                    <p>${esc(n.message)}</p>
                    <small class="muted">${esc(n.createdAt)}</small>
                </div>
            </div>
            ${n.read ? "" : '<span class="status-badge">Mới</span>'}
        </div>
    `).join("") || '<p class="muted" style="padding:22px;text-align:center">Không có thông báo nào.</p>';
}

function readNotification(id) {
    const notice = notifications.find(n => n.id === Number(id));
    if (!notice) return;

    notice.read = true;
    persist();
    updateNoticeCount();
    renderNotifications();

    if (notice.taskId) openDetail(notice.taskId);
}

function markNotificationsRead() {
    notifications.forEach(n => {
        if (n.target === currentUser) n.read = true;
    });
    persist();
    updateNoticeCount();
    renderNotifications();
}

// ==========================================
// CÀI ĐẶT & SAO LƯU DỮ LIỆU
// ==========================================

function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function exportJSON() {
    const payload = {
        exportedAt: new Date().toISOString(),
        user: currentUser,
        projects: myProjects(),
        tasks: myTasks()
    };
    downloadFile(
        `taskflow-backup-${dateToday()}.json`,
        JSON.stringify(payload, null, 2),
        "application/json"
    );
}

function exportCSV() {
    const headers = ["Tiêu đề", "Mô tả", "Dự án", "Người phụ trách", "Trạng thái", "Ưu tiên", "Ngày bắt đầu", "Hạn hoàn thành"];
    const escapeCSV = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;

    const rows = myTasks().map(t => [
        t.title,
        t.desc,
        projectTitle(t.projectId),
        t.assignee,
        statusText(t.status),
        t.priority,
        t.start || "",
        t.due || ""
    ].map(escapeCSV).join(","));

    const csvContent = "\uFEFF" + [headers.map(escapeCSV).join(","), ...rows].join("\n");
    downloadFile(`taskflow-tasks-${dateToday()}.csv`, csvContent, "text/csv;charset=utf-8;");
}

function importJSON(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const parsed = JSON.parse(e.target.result);
            if (!Array.isArray(parsed.tasks)) {
                alert("File JSON không đúng định dạng sao lưu của TaskFlow Pro.");
                return;
            }

            const existingProjectIds = new Set(projects.map(p => p.id));
            if (Array.isArray(parsed.projects)) {
                parsed.projects.forEach(p => {
                    if (p && p.name && !existingProjectIds.has(Number(p.id))) {
                        projects.push({
                            ...p,
                            id: Number(p.id) || uid(),
                            owner: currentUser,
                            members: Array.from(new Set([currentUser, ...(p.members || [])]))
                        });
                    }
                });
            }

            const existingTaskIds = new Set(tasks.map(t => t.id));
            let importedCount = 0;

            parsed.tasks.forEach((t, idx) => {
                if (!t || !t.title) return;
                const newId = existingTaskIds.has(Number(t.id)) ? uid() + idx : (Number(t.id) || uid() + idx);
                tasks.push({
                    ...t,
                    id: newId,
                    owner: currentUser,
                    assignee: t.assignee || currentUser,
                    projectId: t.projectId ? Number(t.projectId) : null
                });
                importedCount++;
            });

            persist();
            refreshViews();
            alert(`Đã nhập thành công ${importedCount} công việc!`);
        } catch {
            alert("Không thể đọc file JSON. Vui lòng kiểm tra lại.");
        } finally {
            event.target.value = "";
        }
    };
    reader.readAsText(file);
}

function clearMyTasks() {
    const count = tasks.filter(t => t.owner === currentUser).length;
    if (!count) {
        alert("Bạn không có công việc nào để xóa.");
        return;
    }

    if (!confirm(`Xóa vĩnh viễn toàn bộ ${count} công việc do bạn tạo?`)) return;

    tasks = tasks.filter(t => t.owner !== currentUser);
    persist();
    refreshViews();
}

// ==========================================
// PWA + THÔNG BÁO HỆ THỐNG
// ==========================================

const swReady = ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost"))
    ? navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).catch(() => null)
    : Promise.resolve(null);

navigator.serviceWorker?.addEventListener("message", e => {
    if (e.data && e.data.openTask && currentUser) openDetail(e.data.openTask);
});

function idbOpen() {
    return new Promise((ok, no) => {
        const q = indexedDB.open("tf-sw", 1);
        q.onupgradeneeded = () => q.result.createObjectStore("kv");
        q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error);
    });
}

// Ghi danh sách công việc còn hạn để service worker nhắc khi trang đã đóng
async function syncDeadlinesToSW() {
    if (!currentUser || !("indexedDB" in window)) return;
    try {
        const db = await idbOpen();
        const store = db.transaction("kv", "readwrite").objectStore("kv");
        const old = await new Promise(ok => { const r = store.get("deadlines"); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
        store.put({
            user: currentUser,
            tasks: myTasks().filter(t => t.due && t.status !== "done").map(t => ({ id: t.id, title: t.title, due: t.due })),
            swSent: (old && old.swSent) || []
        }, "deadlines");
    } catch { /* bỏ qua */ }
}

async function notifyOS(title, body, tag, taskId) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const reg = await swReady;
    const opts = { body, tag, icon: "icon-192.png", badge: "icon-192.png", data: { taskId } };
    try { reg ? await reg.showNotification(title, opts) : new Notification(title, opts); } catch { /* bỏ qua */ }
}

function pushStatusText() {
    const el = document.getElementById("pushStatus"), btn = document.getElementById("btnEnablePush");
    if (!el) return;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
    let msg = "", off = false;
    if (!("Notification" in window)) { msg = ios && !standalone ? "Trên iPhone: bấm Chia sẻ → “Thêm vào Màn hình chính”, rồi mở ứng dụng từ biểu tượng để bật thông báo." : "Trình duyệt này không hỗ trợ thông báo."; off = true; }
    else if (Notification.permission === "granted") { msg = "Đã bật. Nhắc hạn nền khi đóng trang chạy trên Chrome/Edge Android; trên thiết bị khác, thông báo hiện ngay khi bạn mở lại ứng dụng."; off = true; }
    else if (Notification.permission === "denied") { msg = "Thông báo đang bị chặn. Hãy cho phép lại trong cài đặt trang web của trình duyệt."; off = true; }
    el.textContent = msg; if (btn) btn.disabled = off;
}

async function enableOSNotifications() {
    if (!("Notification" in window)) return pushStatusText();
    const result = await Notification.requestPermission();
    if (result === "granted") {
        const reg = await swReady;
        try { await reg?.periodicSync?.register("tf-deadlines", { minInterval: 6 * 3600 * 1000 }); } catch { /* không hỗ trợ */ }
        await syncDeadlinesToSW();
        reg?.active?.postMessage("check-deadlines");
    }
    pushStatusText();
}

// ==========================================
// KHỞI ĐỘNG ỨNG DỤNG
// ==========================================

if (currentUser && users.some(u => u.name === currentUser)) {
    startApp();
}

// ==========================================
// HỘP THOẠI: FOCUS, ESC, KHÓA TAB
// ==========================================

(function setupModalAccessibility() {
    const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const openers = new Map();

    document.querySelectorAll(".modal").forEach(modal => {
        new MutationObserver(() => {
            const isOpen = modal.classList.contains("show");

            if (isOpen && !openers.has(modal)) {
                const el = document.activeElement;
                openers.set(modal, { el, label: el && el.getAttribute ? el.getAttribute("aria-label") : null });
                const box = modal.querySelector(".modal-box");
                const first = box.querySelector("input:not([type=hidden]),select,textarea") ||
                              box.querySelector(FOCUSABLE);
                setTimeout(() => (first || box).focus(), 0);
            } else if (!isOpen && openers.has(modal)) {
                const { el, label } = openers.get(modal);
                openers.delete(modal);
                // Nút mở có thể đã bị vẽ lại: tìm nút cùng nhãn, không có thì về vùng nội dung
                const target = (el && document.contains(el) && el) ||
                    (label && [...document.querySelectorAll("[aria-label]")].find(n => n.getAttribute("aria-label") === label)) ||
                    document.getElementById("main");
                target?.focus();
            }
        }).observe(modal, { attributes: true, attributeFilter: ["class"] });
    });

    document.addEventListener("keydown", e => {
        const modal = document.querySelector(".modal.show");
        if (!modal) return;

        if (e.key === "Escape") {
            modal.querySelector(".modal-heading button")?.click();
            return;
        }

        if (e.key === "Tab") {
            const items = [...modal.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
            if (!items.length) return;
            const first = items[0], last = items[items.length - 1];

            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault(); last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault(); first.focus();
            }
        }
    });
})();
