// Sidebar tab tree: pure helpers for nested tab groups (no DOM access).

export function tabRef(tabId) { return `tab:${tabId}`; }
export function groupRef(groupId) { return `group:${groupId}`; }

export function parseRef(ref) {
  const s = String(ref || "");
  const i = s.indexOf(":");
  if (i < 0) return null;
  const kind = s.slice(0, i), id = s.slice(i + 1);
  if ((kind !== "tab" && kind !== "group") || !id) return null;
  return { kind, id };
}

function nodeMatches(node, ref) {
  const p = parseRef(ref);
  if (!p || !node) return false;
  if (p.kind === "tab") return node.type === "tab" && node.tabId === p.id;
  return node.type === "group" && node.id === p.id;
}

export function newGroupId(seen = new Set()) {
  let id;
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    for (;;) {
      const arr = new Uint8Array(4);
      crypto.getRandomValues(arr);
      id = "grp-" + [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
      if (!seen.has(id)) return id;
    }
  }
  do { id = "grp-" + Math.random().toString(16).slice(2, 10); } while (seen.has(id));
  return id;
}

export function normalizeSidebarTree(input, tabs) {
  const valid = new Set((tabs || []).map((t) => t.id));
  const seenTabs = new Set();
  const seenGroups = new Set();
  let budget = 5000;
  const walk = (nodes, depth) => {
    const out = [];
    if (!Array.isArray(nodes) || depth > 30) return out;
    for (const raw of nodes) {
      if (budget <= 0) break;
      if (!raw || typeof raw !== "object") continue;
      if (raw.type === "tab") {
        const tid = raw.tabId;
        if (typeof tid === "string" && valid.has(tid) && !seenTabs.has(tid)) {
          seenTabs.add(tid); budget -= 1;
          out.push({ type: "tab", tabId: tid });
        }
      } else if (raw.type === "group") {
        let gid = typeof raw.id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(raw.id) && !seenGroups.has(raw.id) ? raw.id : null;
        if (!gid) gid = newGroupId(seenGroups);
        seenGroups.add(gid);
        const name = String(raw.name || "未命名分组").trim().slice(0, 80) || "未命名分组";
        const children = walk(raw.children, depth + 1);
        budget -= 1;
        out.push({ type: "group", id: gid, name, collapsed: !!raw.collapsed, children });
      }
    }
    return out;
  };
  const tree = walk(input, 0);
  for (const t of tabs || []) {
    if (!seenTabs.has(t.id)) {
      seenTabs.add(t.id);
      tree.push({ type: "tab", tabId: t.id });
    }
  }
  return tree;
}

export function countGroupTabs(group) {
  let n = 0;
  for (const c of group?.children || []) {
    if (c.type === "tab") n += 1;
    else if (c.type === "group") n += countGroupTabs(c);
  }
  return n;
}

export function flattenTreeTabs(tree) {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (n.type === "tab") out.push(n.tabId);
      else if (n.type === "group") walk(n.children);
    }
  };
  walk(tree);
  return out;
}

export function collectGroupIds(tree, out = new Set()) {
  for (const n of tree || []) {
    if (n.type === "group") {
      out.add(n.id);
      collectGroupIds(n.children, out);
    }
  }
  return out;
}

export function locateNode(tree, ref) {
  const walk = (nodes, parentGroup) => {
    for (let i = 0; i < (nodes || []).length; i++) {
      const n = nodes[i];
      if (nodeMatches(n, ref)) return { node: n, siblings: nodes, index: i, parentGroup };
      if (n.type === "group") {
        const hit = walk(n.children || [], n);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(tree || [], null);
}

export function findGroup(tree, groupId) {
  return locateNode(tree, groupRef(groupId))?.node || null;
}

export function groupContainsRef(group, ref) {
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (nodeMatches(n, ref)) return true;
      if (n.type === "group" && walk(n.children || [])) return true;
    }
    return false;
  };
  return walk(group?.children || []);
}

export function canMoveNode(tree, dragRef, targetRef, place) {
  if (!dragRef || dragRef === targetRef) return false;
  const dragLoc = locateNode(tree, dragRef);
  if (!dragLoc) return false;
  if (!targetRef) return place === "root-end" || place === "end";
  const targetLoc = locateNode(tree, targetRef);
  if (!targetLoc) return false;
  if (place === "inside" && targetLoc.node.type !== "group") return false;
  if (dragLoc.node.type === "group" && groupContainsRef(dragLoc.node, targetRef)) return false;
  return true;
}

export function moveNode(tree, dragRef, targetRef, place) {
  if (!canMoveNode(tree, dragRef, targetRef, place)) return { moved: false };
  const loc = locateNode(tree, dragRef);
  const [node] = loc.siblings.splice(loc.index, 1);
  let expandedGroupId = null;
  if (!targetRef) {
    tree.push(node);
    return { moved: true, expandedGroupId };
  }
  const tloc = locateNode(tree, targetRef);
  if (!tloc) {
    tree.push(node);
    return { moved: true, expandedGroupId };
  }
  if (place === "inside" && tloc.node.type === "group") {
    if (!Array.isArray(tloc.node.children)) tloc.node.children = [];
    tloc.node.children.push(node);
    tloc.node.collapsed = false;
    expandedGroupId = tloc.node.id;
  } else {
    const idx = place === "after" ? tloc.index + 1 : tloc.index;
    tloc.siblings.splice(idx, 0, node);
  }
  return { moved: true, expandedGroupId };
}

export function addGroupNode(tree, name, parentRef = null) {
  const gid = newGroupId(collectGroupIds(tree));
  const group = { type: "group", id: gid, name, collapsed: false, children: [] };
  if (parentRef) {
    const parent = findGroup(tree, parentRef);
    if (!parent) return null;
    if (!Array.isArray(parent.children)) parent.children = [];
    parent.children.push(group);
    parent.collapsed = false;
  } else {
    tree.push(group);
  }
  return group;
}

export function removeGroupKeepChildren(tree, groupId) {
  const loc = locateNode(tree, groupRef(groupId));
  if (!loc || loc.node.type !== "group") return false;
  const kids = Array.isArray(loc.node.children) ? loc.node.children : [];
  loc.siblings.splice(loc.index, 1, ...kids);
  return true;
}

export function renameGroupNode(tree, groupId, name) {
  const g = findGroup(tree, groupId);
  if (!g) return false;
  g.name = name;
  return true;
}
