.class public final synthetic Lcom/android/systemui/screenshot/-$$Lambda$GlobalScreenshot$3$mD5oxB96yy5OyA15jvMK6yufFwk;
.super Ljava/lang/Object;
.source "lambda"

# interfaces
.implements Ljava/lang/Runnable;


# instance fields
.field private final synthetic f$0:Lcom/android/systemui/screenshot/GlobalScreenshot$3;

.field private final synthetic f$1:Ljava/util/function/Consumer;


# direct methods
.method public synthetic constructor <init>(Lcom/android/systemui/screenshot/GlobalScreenshot$3;Ljava/util/function/Consumer;)V
    .locals 0

    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    iput-object p1, p0, Lcom/android/systemui/screenshot/-$$Lambda$GlobalScreenshot$3$mD5oxB96yy5OyA15jvMK6yufFwk;->f$0:Lcom/android/systemui/screenshot/GlobalScreenshot$3;

    iput-object p2, p0, Lcom/android/systemui/screenshot/-$$Lambda$GlobalScreenshot$3$mD5oxB96yy5OyA15jvMK6yufFwk;->f$1:Ljava/util/function/Consumer;

    return-void
.end method


# virtual methods
.method public final run()V
    .locals 1

    iget-object v0, p0, Lcom/android/systemui/screenshot/-$$Lambda$GlobalScreenshot$3$mD5oxB96yy5OyA15jvMK6yufFwk;->f$0:Lcom/android/systemui/screenshot/GlobalScreenshot$3;

    iget-object p0, p0, Lcom/android/systemui/screenshot/-$$Lambda$GlobalScreenshot$3$mD5oxB96yy5OyA15jvMK6yufFwk;->f$1:Ljava/util/function/Consumer;

    invoke-virtual {v0, p0}, Lcom/android/systemui/screenshot/GlobalScreenshot$3;->lambda$onClick$0$GlobalScreenshot$3(Ljava/util/function/Consumer;)V

    return-void
.end method
