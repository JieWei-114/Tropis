import type { Messages } from './en';

export const zh: Messages = {
  nav: {
    label: '主导航',
    status: '运行状态',
    changelog: '更新内容',
    pricing: '价格',
    console: '打开控制台',
    skip: '跳到正文',
  },
  foot: {
    line: 'Tropis 以 MIT 许可证开源。',
    source: '源代码',
    language: '语言',
  },
  notFound: {
    title: '没有这个页面',
    body: '网址可能打错了，或者页面已经搬走。',
    back: '回到首页',
  },
  home: {
    metaTitle: '看见用户在做什么',
    metaDescription:
      'Tropis 记录用户打开了哪些页面、按了哪些按钮，并显示在即时更新的面板上。它运行在你自己的服务器上。',
    title: '用户正在做什么，现在就看得到',
    intro:
      'Tropis 记录用户打开了哪些页面、按了哪些按钮，并显示在即时更新的面板上。它运行在你自己的服务器上，数据留在你手里。',
    primary: '打开控制台',
    secondary: '要花多少钱',
    screenshot:
      'Tropis 控制台：过去 24 小时的事件、每分钟事件数的图表，以及最新事件列表。',
    questionsTitle: '它能回答这些问题',
    questions: [
      {
        picture: 'minutes',
        title: '现在发生了什么？',
        body: '事件几秒内就会出现。错误有自己的颜色，新版本出了问题，当下那一分钟就看得见。',
        alt: '每分钟事件数的柱状图，错误以红色标出。',
      },
      {
        picture: 'pages',
        title: '大家都在用什么？',
        body: '过去一周最多人打开的页面、最常用的操作，以及每天来了多少人。',
        alt: '最常打开的页面列表，每一项附一条长度条。',
      },
      {
        picture: 'funnel',
        title: '他们停在哪一步？',
        body: '从打开第一个页面到登录，每一步还剩下多少人。',
        alt: '从打开页面到登录的三个步骤，以及每一步的人数。',
      },
    ],
    stepsTitle: '一个事件怎样来到你眼前',
    steps: [
      {
        title: '你的应用送出',
        body: '一小段脚本把事件分批收集。访客同意之前，什么都不记录。',
      },
      {
        title: '队列先保管',
        body: 'Pulsar 会保留每个事件，直到存好为止。数据库停了，事件只会晚到，不会丢。',
      },
      {
        title: '统计',
        body: 'ClickHouse 把它存下来，几百万个事件的问题不到一秒就有答案。',
      },
      {
        title: '你看到了',
        body: '开着的面板会立刻收到通知，不用刷新，也不用等每晚的报表。',
      },
    ],
    buildTitle: '给负责运行它的人',
    buildBody:
      'Tropis 也是一个现代系统的完整示范：每个部分都有它的工作，每个选择都写下了理由。',
    buildItems: [
      ['处理请求', 'NestJS、Connect RPC、Envoy Gateway'],
      ['传送事件', 'Pulsar、Kafka、Flink、Temporal'],
      ['保存数据', 'MongoDB、PostgreSQL、ClickHouse、Redis'],
      ['守住安全', 'Vault、Open Policy Agent、Rust 写的密钥服务'],
      ['部署与监控', 'Kubernetes、Argo CD、Prometheus、Grafana'],
    ],
    buildLink: '看看它是怎样搭起来的',
  },
  pricing: {
    metaTitle: '价格',
    metaDescription:
      'Tropis 免费而且开源。你只需要负担运行它的服务器，不按事件数或人数收费。',
    title: '免费，服务器由你准备',
    intro:
      '没有方案要选，也不按事件数或人数计费。MIT 许可证允许你使用、修改，以及出售你用它做出来的东西。',
    includedTitle: '你会得到',
    included: [
      '全部功能，事件数和人数都不限',
      '网页、桌面和手机版的控制台',
      '追踪脚本和带类型的客户端库',
      '用 Docker 或 Kubernetes 运行所需的文件',
    ],
    needTitle: '你需要准备',
    need: [
      '试用：一台装了 Docker 的电脑，约 8 GB 空闲内存',
      '正式使用：Kubernetes 集群和数据库',
      '有人负责维护；我们没有付费支持',
    ],
    action: '取得源代码',
  },
  status: {
    metaTitle: '运行状态',
    metaDescription:
      'Tropis 现在是否正常：打开页面时即时检查，并显示回应速度。',
    title: 'Tropis 现在正常吗？',
    intro: '以下是你打开这个页面时的检查结果。',
    checking: '检查中…',
    parts: {
      site: { name: '这个网站', about: '你正在看的页面。' },
      api: { name: '接收事件', about: '接收你的应用送来的事件，并处理登录。' },
      rpc: { name: '面板数据', about: '控制台需要数字时，由它回答。' },
    },
    states: {
      up: '正常',
      slow: '偏慢',
      down: '没有回应',
      absent: '未连接',
    },
    absentNote:
      '这个网站目前单独运行，没有连接 Tropis 的其他部分，所以没有可检查的对象。',
    took: '{ms} 毫秒内回应',
    liveTitle: '回应有多快',
    liveIntro: '只要有人开着这个页面，每五秒就会问一次。',
    live: {
      connecting: '等待第一个回应…',
      latest: '{ms} 毫秒',
      latestLabel: '最近一次询问',
      failed: '没有回应',
      reconnecting: '没有连接，正在重试…',
      full: '现在很多人在看，有空位时会自动开始。',
      chart: '回应时间，由旧到新。最慢的一次是 {ms} 毫秒。',
      older: '较早',
      now: '现在',
    },
  },
  changelog: {
    metaTitle: '更新内容',
    metaDescription: 'Tropis 每个版本改了什么，以及你希望接下来做什么。',
    title: '更新内容',
    intro: '每个版本改了什么，最新的在前面。说明以英文写成。',
    empty: '还没有发布任何版本。第一个版本发布后会出现在这里。',
    unavailable: '暂时无法读取版本列表，你也可以在 GitHub 上看。',
    onGitHub: '到 GitHub 看版本列表',
  },
  poll: {
    title: '接下来应该做什么？',
    intro: '选一个。我们只统计答案，不记录你是谁。',
    options: {
      retention: '看出哪些人每周都会回来',
      alerts: '出问题时收到通知',
      sources: '看出访客是从哪些网站来的',
      compare: '把两个星期放在一起比较',
    },
    submit: '送出我的答案',
    sending: '送出中…',
    done: '谢谢，你的答案已经算进去了。',
    choose: '请先选一个。',
    failed: '没有成功，请一分钟后再试。',
    closed: '这个网站目前不收集答案。',
  },
};
