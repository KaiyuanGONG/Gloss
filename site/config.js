// Everything that changes between deployments of this site.
export const site = {
  // The gateway's public trial application endpoint. Its origin must also be
  // in the site's Content-Security-Policy (connect-src), and this site's origin
  // in the gateway's GLOSS_INVITE_APPLY_ORIGINS.
  applyEndpoint: "https://try.meetgloss.com/v1/invites/apply",
  // For people who already have an invitation.
  trialUrl: "https://try.meetgloss.com",
  // Direct entry for returning users and people with their own API Key.
  webAppUrl: { show: true, url: "https://app.meetgloss.com" },
  contact: "trial@meetgloss.com",
  // Public open-source repository: shows GitHub links and Open-Source Local Build copy.
  github: { show: true, url: "https://github.com/KaiyuanGONG/Gloss" },
  douyin: { show: true, url: "https://www.douyin.com/user/MS4wLjABAAAAo4JNqAdKNNSjxgBtYmWVCJbsM8U4nCCoYPKKU6zARZo" },
  xiaohongshu: { show: true, url: "https://xhslink.cn/o/1QCBXowFFHf" },
  // Public Windows download: card download enabled; hero stays 2x2 while heroShow is false.
  download: {
    show: true,
    heroShow: false,
    windowsUrl: "https://github.com/KaiyuanGONG/Gloss/releases/latest/download/Gloss.Setup.1.2.0.exe",
    portableUrl: "https://github.com/KaiyuanGONG/Gloss/releases/latest/download/Gloss-1.2.0-portable.exe",
  },
};
