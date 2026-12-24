/** Every text of the site. zh.ts must have the same shape. */
export const en = {
  nav: {
    label: 'Main',
    status: 'Status',
    changelog: "What's new",
    pricing: 'Pricing',
    console: 'Open the console',
    skip: 'Skip to content',
  },
  foot: {
    line: 'Tropis is open source under the MIT licence.',
    source: 'Source code',
    language: 'Language',
  },
  notFound: {
    title: 'This page does not exist',
    body: 'The address may be mistyped, or the page has moved.',
    back: 'Go to the home page',
  },
  home: {
    metaTitle: 'See what people do in your product',
    metaDescription:
      'Tropis records the pages people open and the buttons they press, and shows them on a live dashboard that runs on your own servers.',
    title: 'See what people do in your product, while they do it',
    intro:
      'Tropis records the pages people open and the buttons they press, and shows them on a live dashboard. It runs on your own servers, so the data stays with you.',
    primary: 'Open the console',
    secondary: 'What it costs',
    screenshot:
      'The Tropis console: events of the last 24 hours, a chart of events per minute and a list of the latest events.',
    questionsTitle: 'Questions it answers',
    questions: [
      {
        picture: 'minutes',
        title: 'What is happening right now?',
        body: 'Events show up within seconds. Errors have their own colour, so a bad release stands out in the minute it goes out.',
        alt: 'Bar chart of events per minute, errors marked in red.',
      },
      {
        picture: 'pages',
        title: 'What do people use?',
        body: 'The pages opened most and the actions taken most over the last week, and how many people came each day.',
        alt: 'List of the most opened pages with a bar for each.',
      },
      {
        picture: 'funnel',
        title: 'Where do they stop?',
        body: 'How many of the visitors went on to the next step, from the first page they opened to signing in.',
        alt: 'Three steps from opening a page to signing in, with how many people got to each.',
      },
    ],
    stepsTitle: 'How an event reaches your screen',
    steps: [
      {
        title: 'Your app sends it',
        body: 'A small script collects events in batches. Nothing is recorded before the visitor has agreed.',
      },
      {
        title: 'A queue keeps it safe',
        body: 'Pulsar holds each event until it is stored. A database that is down delays events and loses none.',
      },
      {
        title: 'It is counted',
        body: 'ClickHouse stores it and answers questions over millions of events in less than a second.',
      },
      {
        title: 'You see it',
        body: 'The open dashboard is told at once. No reload, no waiting for the nightly report.',
      },
    ],
    buildTitle: 'For the people who will run it',
    buildBody:
      'Tropis is also a worked example of a modern system: every part has a job, and each choice is written down with its reasons.',
    buildItems: [
      ['Handles requests', 'NestJS, Connect RPC, Envoy Gateway'],
      ['Moves events', 'Pulsar, Kafka, Flink, Temporal'],
      ['Keeps data', 'MongoDB, PostgreSQL, ClickHouse, Redis'],
      ['Guards it', 'Vault, Open Policy Agent, a key service in Rust'],
      ['Runs and watches it', 'Kubernetes, Argo CD, Prometheus, Grafana'],
    ],
    buildLink: 'Read how it is built',
  },
  pricing: {
    metaTitle: 'Pricing',
    metaDescription:
      'Tropis is free and open source. You pay for the servers it runs on, and nothing per event or per seat.',
    title: 'Free. You bring the servers.',
    intro:
      'There is no plan to choose, and nothing is counted per event or per person. The MIT licence lets you use, change and sell what you build with it.',
    includedTitle: 'What you get',
    included: [
      'Every feature, for any number of events and people',
      'The console for web, desktop and phone',
      'The tracking script and a typed client library',
      'Files to run it with Docker or Kubernetes',
    ],
    needTitle: 'What you need',
    need: [
      'To try it: one computer with Docker and about 8 GB of free memory',
      'To run it for real: a Kubernetes cluster and databases',
      'Somebody to look after it; there is no paid support',
    ],
    action: 'Get the source code',
  },
  status: {
    metaTitle: 'Status',
    metaDescription:
      'Whether Tropis is working right now, checked as you open the page, and how fast it answers.',
    title: 'Is Tropis working?',
    intro: 'Checked at the moment you opened this page.',
    checking: 'Checking…',
    parts: {
      site: {
        name: 'This website',
        about: 'The pages you are reading.',
      },
      api: {
        name: 'Receiving events',
        about: 'Takes in what your apps send, and signs people in.',
      },
      rpc: {
        name: 'Dashboard data',
        about: 'Answers the console when it asks for figures.',
      },
    },
    states: {
      up: 'Working',
      slow: 'Slow',
      down: 'Not answering',
      absent: 'Not connected',
    },
    absentNote:
      'This copy of the site runs without the rest of Tropis, so there is nothing to check behind it.',
    took: 'answered in {ms} ms',
    liveTitle: 'How fast it answers',
    liveIntro:
      'Asked every five seconds for as long as somebody is watching this page.',
    live: {
      connecting: 'Waiting for the first answer…',
      latest: '{ms} ms',
      latestLabel: 'last time we asked',
      failed: 'no answer',
      reconnecting: 'No connection. Trying again…',
      full: 'Many people are watching right now. This starts by itself once there is room.',
      chart: 'Answer times, oldest to newest. The slowest took {ms} ms.',
      older: 'older',
      now: 'now',
    },
  },
  changelog: {
    metaTitle: "What's new",
    metaDescription:
      'What changed in each release of Tropis, and a say in what comes next.',
    title: "What's new",
    intro: 'What changed in each release, newest first.',
    empty: 'Nothing has been released yet. The first release will appear here.',
    unavailable:
      'The list of releases could not be loaded just now. It is on GitHub too.',
    onGitHub: 'See the releases on GitHub',
  },
  poll: {
    title: 'What should come next?',
    intro: 'Pick one. We count the answers and nothing about you.',
    options: {
      retention: 'See who comes back week after week',
      alerts: 'Get a message when something is wrong',
      export: 'Download the figures as a spreadsheet',
      compare: 'Compare two weeks side by side',
    },
    submit: 'Send my answer',
    sending: 'Sending…',
    done: 'Thank you, your answer is counted.',
    choose: 'Please pick one first.',
    failed: 'That did not work. Please try again in a minute.',
    closed: 'Answers are not collected on this copy of the site.',
  },
};

export type Messages = typeof en;
