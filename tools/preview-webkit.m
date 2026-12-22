// Offline macOS renderer for the generated sample fixture. No browser profile.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

@interface Preview : NSObject <WKNavigationDelegate>
@property(nonatomic,strong) WKWebView *page;
@property(nonatomic) NSInteger width;
@property(nonatomic) NSInteger height;
@property(nonatomic) BOOL success;
@property(nonatomic) BOOL screenshot;
@property(nonatomic) int retries;
@end

@implementation Preview
- (void)webView:(WKWebView *)page decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))completion {
    NSString *url=action.request.URL.absoluteString;
    // The restricted editor fixture embeds sandboxed inline documents.
    BOOL inlineFrame=action.targetFrame && !action.targetFrame.isMainFrame &&
                     [url isEqualToString:@"about:srcdoc"];
    completion(([url isEqualToString:@"about:blank"] || inlineFrame) ?
               WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    fprintf(stderr,"WebKit content process terminated\n");
    CFRunLoopStop(CFRunLoopGetMain());
}
- (void)verify {
    NSString *read = @"[innerWidth,innerHeight,document.body.cloneNode(false).outerHTML]";
    [self.page evaluateJavaScript:read completionHandler:^(NSArray *r,NSError *err){
        if(err || r.count!=3 || [r[0] integerValue]!=self.width || [r[1] integerValue]!=self.height){
            NSLog(@"Preview failed %@",err);
            CFRunLoopStop(CFRunLoopGetMain());
            return;
        }
        NSString *tag=r[2];
        BOOL ready=[tag containsString:self.screenshot?@"data-bounds=":@"data-step=\"passed\""];
        if([tag containsString:@"data-error="] || (!ready && ++self.retries>80)){
            NSLog(@"Preview stopped at %@",tag);
            CFRunLoopStop(CFRunLoopGetMain());
            return;
        }
        if(!ready){
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,50*NSEC_PER_MSEC),dispatch_get_main_queue(),^{[self verify];});
            return;
        }
        printf("%s\n",tag.UTF8String);
        if(!self.screenshot){self.success=YES;CFRunLoopStop(CFRunLoopGetMain());return;}
        WKSnapshotConfiguration *cfg=[WKSnapshotConfiguration new];
        cfg.snapshotWidth=@(self.width*2/(NSScreen.mainScreen.backingScaleFactor?:1.0));
        [self.page takeSnapshotWithConfiguration:cfg completionHandler:^(NSImage *shot,NSError *error){
            NSBitmapImageRep *rep=shot?[[NSBitmapImageRep alloc] initWithData:shot.TIFFRepresentation]:nil;
            NSData *png=[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if(error || !rep || rep.pixelsWide!=self.width*2 || rep.pixelsHigh!=self.height*2 ||
              png.length<20000 || ![png writeToFile:@"screen.png" options:NSDataWritingWithoutOverwriting error:&error]){
                NSLog(@"Preview image unavailable at requested size (%ld x %ld) %@",rep.pixelsWide,rep.pixelsHigh,error);
            }else self.success=YES;
            CFRunLoopStop(CFRunLoopGetMain());
        }];
    }];
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    [self verify];
}
@end

int main(int argc,const char *argv[]){
    @autoreleasepool{
        if(argc!=4)return 1;
        NSString *html=[[NSString alloc] initWithData:NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile encoding:NSUTF8StringEncoding];
        if(![html containsString:@"connect-src 'none'"] || ![html containsString:@"default-src 'none'"])return 1;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        Preview *p=[Preview new];
        p.width=atoi(argv[1]);
        p.height=atoi(argv[2]);
        p.screenshot=atoi(argv[3])==1;
        if(p.width<300 || p.width>1600 || p.height<300 || p.height>2000)return 1;
        WKWebViewConfiguration *cfg=[WKWebViewConfiguration new];
        cfg.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
        p.page=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,p.width,p.height) configuration:cfg];
        p.page.navigationDelegate=p;
        [p.page loadHTMLString:html baseURL:nil];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,16*NSEC_PER_SEC),dispatch_get_main_queue(),^{
            fprintf(stderr,"Preview timed out\n");
            CFRunLoopStop(CFRunLoopGetMain());
        });
        CFRunLoopRun();
        return p.success?0:1;
    }
}
