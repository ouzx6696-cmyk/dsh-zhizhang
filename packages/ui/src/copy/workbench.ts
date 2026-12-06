/** 写作区（@zhizhang/workbench/client）文案：章节列表、阅读器、源码编辑器、查找栏、头条列表。 */
export const WORKBENCH_COPY = {
  list: {
    chapters: "章节列表",
    empty: "还没有章节",
    emptyHint: "新建一章，或让创作搭档为你规划第一章。",
    words: (n: number) => `${n.toLocaleString("zh-CN")} 字`,
    ordinal: (n: number) => String(n).padStart(2, "0"),
    articles: "头条文章",
    articleNav: "文章列表",
    emptyArticles: "还没有头条文章",
    emptyArticlesHint: "新建选题后会在这里显示进度。",
    score: (n: number) => `${n} 分`,
  },
  reader: {
    pick: "请选择章节",
    pickHint: "从左侧章节列表中选择一章阅读或编辑。",
    chapterOrdinal: (n: number) => `第 ${n} 章`,
    chapterKicker: (n: number) => {
      const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
      let cn = String(n);
      if (n > 0 && n < 10) cn = digits[n];
      else if (n >= 10 && n < 20) cn = `十${n % 10 === 0 ? "" : digits[n % 10]}`;
      else if (n >= 20 && n < 100)
        cn = `${digits[Math.floor(n / 10)]}十${n % 10 === 0 ? "" : digits[n % 10]}`;
      return `第 ${cn.split("").join(" ")} 章`;
    },
    editLabel: "编辑正文",
    find: "查找",
    findHint: "Ctrl+F 查找",
    doubleClickHint: "双击正文即可编辑 · Ctrl+F 查找",
    emptyClickHint: "双击此处开始写作，或在右侧创作搭档输入 /write 起稿",
    loadFailed: "章节加载失败",
  },
  editor: {
    title: "正文编辑",
    save: "保存",
    saving: "保存中…",
    cancel: "取消",
    readMode: "只读阅读",
    discard: "再按一次放弃修改",
    hint: "Ctrl+S 原地保存 · Esc 退出",
    statusSaved: "已保存",
    statusStashed: "草稿已暂存",
    statusDirty: "有未保存修改",
    statusStashFailed: "草稿暂存失败",
    findOpen: "查找替换",
    findPanel: "文本查找与替换",
    shortcuts: "Ctrl+F 查找 · Ctrl+H 替换",
    draftOffer: "未保存草稿恢复",
    restore: "恢复草稿",
    discardDraft: "丢弃草稿",
    stashFull: "本地草稿空间已满，无法继续暂存",
    clearOtherDrafts: "清理其他作品草稿",
    clearOtherDraftsConfirm: (n: number) => `将清理其他作品的 ${n} 份本地草稿，是否继续？`,
    restoreLead: (when: string, chars: number) => `发现 ${when} 的未保存草稿（${chars} 字）`,
    replacedAll: (n: number) => `已替换 ${n} 处`,
    words: (n: number) => `${n.toLocaleString("zh-CN")} 字`,
    leave: "有未保存修改，离开将放弃这些修改。是否继续？",
    confirmClearChapter: "即将清空整章正文并保存，旧正文会自动备份至 history/。确定清空吗？",
  },
  find: {
    panel: "查找与替换",
    placeholder: "查找…",
    label: "查找文本",
    replacePlaceholder: "替换为…",
    replaceLabel: "替换文本",
    matchCase: "区分大小写",
    previous: "上一处",
    next: "下一处",
    close: "关闭查找",
    replace: "替换",
    replaceAll: "全部替换",
    count: (index: number, total: number) => `${index} / ${total}`,
  },
  dialogs: {
    finalizeAsk: (chapter: string) => `确定将章节 ${chapter} 标记为定稿吗？`,
    finalizeNote: "定稿后该章将作为后续章节一致性检查的稳定基线。",
  },
  toutiao: {
    steps: "头条写作阶段",
    pick: "请选择文章",
    pickHint: "从左侧列表选择一篇头条文章查看详情。",
    delivered: (path: string) => `交稿单已生成：${path}`,
    meta: (genre: string, driver: string) => [genre, driver].filter(Boolean).join(" · "),
  },
  empty: "暂无正文内容",
} as const;
