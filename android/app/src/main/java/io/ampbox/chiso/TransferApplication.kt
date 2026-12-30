package io.ampbox.chiso

/** Complete rollback before services or Activities can reopen transferred data. */
class TransferApplication : android.app.Application() {
    override fun onCreate() {
        super.onCreate()
        AppTransferActivity.recover(this)
    }
}
