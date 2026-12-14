const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

// Expo SDK 57 generates an AppDelegate-owned window. Move only React startup
// into the scene so Expo's existing initialization and linking hooks remain.
const legacyWindow = /^#if os\(iOS\) \|\| os\(tvOS\)\n[ \t]*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n[ \t]*factory\.startReactNative\(\n[ \t]*withModuleName: "main",\n[ \t]*in: window,\n[ \t]*launchOptions: launchOptions\)\n#endif$/m;
const marker = '// Couchside window scene';

const scene = `
${marker}
final class CouchsideSceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
             options connectionOptions: UIScene.ConnectionOptions) {
    guard let windowScene = scene as? UIWindowScene,
          let delegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = delegate.reactNativeFactory else { return }
    // UIKit can reconnect a single scene while the React runtime is still alive.
    if let existing = delegate.window {
      existing.windowScene = windowScene
      window = existing
      existing.makeKeyAndVisible()
      self.scene(scene, openURLContexts: connectionOptions.urlContexts)
      for activity in connectionOptions.userActivities { self.scene(scene, continue: activity) }
      return
    }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    delegate.window = window

    var launchOptions = delegate.initialLaunchOptions ?? [:]
    delegate.initialLaunchOptions = nil
    if let context = connectionOptions.urlContexts.first {
      launchOptions[.url] = context.url
      launchOptions[.sourceApplication] = context.options.sourceApplication
    }
    if let activity = connectionOptions.userActivities.first {
      launchOptions[.userActivityDictionary] = [
        "UIApplicationLaunchOptionsUserActivityKey": activity,
        "UIApplicationLaunchOptionsUserActivityTypeKey": activity.activityType
      ]
    }
    factory.startReactNative(withModuleName: "main", in: window, launchOptions: launchOptions)
    self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    for activity in connectionOptions.userActivities {
      self.scene(scene, continue: activity)
    }
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidBecomeActive(UIApplication.shared)
  }

  func sceneWillResignActive(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillResignActive(UIApplication.shared)
  }

  func sceneDidEnterBackground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationDidEnterBackground(UIApplication.shared)
  }

  func sceneWillEnterForeground(_ scene: UIScene) {
    (UIApplication.shared.delegate as? AppDelegate)?.applicationWillEnterForeground(UIApplication.shared)
  }

  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    guard let delegate = UIApplication.shared.delegate as? AppDelegate else { return }
    for context in contexts {
      var options: [UIApplication.OpenURLOptionsKey: Any] = [
        .openInPlace: context.options.openInPlace
      ]
      options[.sourceApplication] = context.options.sourceApplication
      options[.annotation] = context.options.annotation
      _ = delegate.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  func scene(_ scene: UIScene, continue activity: NSUserActivity) {
    guard let delegate = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = delegate.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
  }
}
`;

module.exports = function withIOSScene(config) {
  config = withInfoPlist(config, config => {
    const manifest = config.modResults.UIApplicationSceneManifest ?? {};
    config.modResults.UIApplicationSceneManifest = {
      ...manifest,
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        ...manifest.UISceneConfigurations,
        UIWindowSceneSessionRoleApplication: [{
          UISceneConfigurationName: 'Couchside',
          UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).CouchsideSceneDelegate',
        }],
      },
    };
    return config;
  });
  return withAppDelegate(config, config => {
    const source = config.modResults.contents;
    if (source.includes(marker)) return config;
    if (config.modResults.language !== 'swift' || !legacyWindow.test(source)) {
      throw new Error('Couchside iOS scene plugin: Expo changed its AppDelegate template. Review window startup before building.');
    }
    config.modResults.contents = source
      .replace('var window: UIWindow?', 'var window: UIWindow?\n  var initialLaunchOptions: [UIApplication.LaunchOptionsKey: Any]?')
      .replace(legacyWindow, '    initialLaunchOptions = launchOptions') + scene;
    return config;
  });
};
