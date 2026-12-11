#import <Cocoa/Cocoa.h>
@interface DayfoldWidgetMenu : NSObject
- (instancetype)initWithRuntime:(NSURL *)runtime support:(NSURL *)support;
- (NSMenu *)menu;
- (void)resumeSync;
- (void)stop;
- (void)handleWidgetURL:(NSURL *)url;
@end
