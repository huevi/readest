#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <Vision/Vision.h>
#import <string.h>

// The caller owns the returned UTF-8 JSON string and frees it with free().
char *readest_recognize_pdf_image(const uint8_t *bytes, size_t size) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytesNoCopy:(void *)bytes length:size freeWhenDone:NO];
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!source) return NULL;

        NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        NSUInteger width = [properties[(__bridge NSString *)kCGImagePropertyPixelWidth] unsignedIntegerValue];
        NSUInteger height = [properties[(__bridge NSString *)kCGImagePropertyPixelHeight] unsignedIntegerValue];
        CGImageRef image = NULL;
        if (width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 6000000) {
            image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
        }
        CFRelease(source);
        if (!image) return NULL;

        VNRecognizeTextRequest *request = [VNRecognizeTextRequest new];
        request.recognitionLevel = VNRequestTextRecognitionLevelFast;
        if (@available(macOS 13.0, iOS 16.0, *)) request.automaticallyDetectsLanguage = YES;
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        BOOL ok = [handler performRequests:@[request] error:NULL];
        // A fast pass makes printed text selectable promptly. If it found
        // nothing, try the more capable model.
        if (ok && request.results.count == 0) {
            request = [VNRecognizeTextRequest new];
            request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
            if (@available(macOS 13.0, iOS 16.0, *)) request.automaticallyDetectsLanguage = YES;
            ok = [handler performRequests:@[request] error:NULL];
        }
        CGImageRelease(image);
        if (!ok) return NULL;

        NSMutableArray *lines = [NSMutableArray array];
        for (VNRecognizedTextObservation *observation in request.results) {
            NSString *text = [observation topCandidates:1].firstObject.string;
            CGRect box = observation.boundingBox;
            if (text.length == 0 || CGRectIsEmpty(box)) continue;
            [lines addObject:@{
                @"text": text,
                @"x": @(box.origin.x), @"y": @(box.origin.y),
                @"width": @(box.size.width), @"height": @(box.size.height),
            }];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:lines options:0 error:NULL];
        const char *utf8 = [[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding] UTF8String];
        return utf8 ? strdup(utf8) : NULL;
    }
}
