// The CLI and the browser panel report the same safe outcomes without displaying desktop output.
export const selectionMessages: Record<string, string> = {
  'multiple-candidates': '最新日期有多篇文章，缺少可区分的发布时间。请在公众号主页核对，暂不自动选文。',
  'list-loading': '文章列表还在加载，请等待加载完成。',
  'list-load-failed': '微信未能加载文章列表，请检查网络并刷新公众号主页。',
  'list-incomplete': '文章列表未读全，请等待列表加载完成后重试。',
  'list-not-at-top': '文章列表不在顶部，请回到公众号文章列表顶部。',
  'list-format-unconfirmed': '文章日期或列表格式无法识别，请核对公众号文章页。',
  'list-changing': '文章列表仍在变化，请等页面稳定后重试。',
  'no-candidates': '列表中没有可核实的候选文章，请检查公众号主页。',
  'candidate-not-confirmed': '正文与候选文章未核对通过，请核实公众号、标题和发布时间。',
  'existing-profile-not-ready': '已打开的公众号主页尚未就绪，请等待页面加载完成。',
  'profile-refresh-unconfirmed': '未确认公众号主页刷新成功，请检查微信是否响应。',
  'list-order-unconfirmed': '列表日期顺序异常，可能有置顶旧文。请加载完整列表再选文。',
  'article-not-in-view': '候选文章卡片已变化或不可见，请回到文章列表顶部。',
  'profile-changed': '公众号主页发生变化，请重新打开目标公众号主页。',
  'article-tab-not-confirmed': '未确认公众号的文章标签，请在独立窗口打开文章列表。',
};
